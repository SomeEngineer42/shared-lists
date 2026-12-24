"""Talks to the Shared lists service. Knows nothing about Home Assistant.

The messages are described in src/shared/protocol.ts.
"""

import asyncio
from collections.abc import Callable
from dataclasses import dataclass, field
import json
import logging
import random
import secrets
import time
from typing import Any, Self
from urllib.parse import urlsplit

from aiohttp import (
    ClientError,
    ClientSession,
    ClientTimeout,
    ClientWebSocketResponse,
    ClientWSTimeout,
    WSMsgType,
)

_LOGGER = logging.getLogger(__name__)

CLOSE_REMOVED = 4403
CLOSE_NO_GROUP = 4404
OPS_PER_PUSH = 50

REQUEST_TIMEOUT = ClientTimeout(total=20)
HELLO_TIMEOUT = 20
# How long someone who changes something waits for the service to confirm it.
PUSH_TIMEOUT = 15
# Pings keep the connection open. The service answers them without waking up, so they cost nothing.
PING_INTERVAL = 50
LONGEST_RETRY = 300
# How often to look for changes while the service asks devices not to stay connected.
REST = 30 * 60
HANG_UP_AFTER = 3


class SharedListsError(Exception):
    """Something went wrong. `reason` is a key in the translations."""

    def __init__(self, reason: str) -> None:
        """Keep the reason."""
        super().__init__(reason)
        self.reason = reason


class CannotConnect(SharedListsError):
    """The service can't be reached or doesn't answer."""

    def __init__(self) -> None:
        """Set the reason."""
        super().__init__("cannot_connect")


class Removed(SharedListsError):
    """Home Assistant is no longer in the group, or the group is gone."""


@dataclass(frozen=True)
class InviteLink:
    """The parts of an invite link: https://<service>/join#<group>.<secret>."""

    url: str
    group_id: str
    secret: str

    @classmethod
    def parse(cls, text: str) -> Self:
        """Read a link that someone pasted."""
        try:
            parts = urlsplit(text.strip())
        except ValueError:
            raise SharedListsError("invalid_link") from None
        group_id, _, secret = parts.fragment.partition(".")
        if (
            parts.scheme not in ("http", "https")
            or not parts.netloc
            or parts.path.rstrip("/") != "/join"
            or not group_id.isalnum()
            or not secret
        ):
            raise SharedListsError("invalid_link")
        return cls(f"{parts.scheme}://{parts.netloc}", group_id, secret)


@dataclass(frozen=True)
class Membership:
    """What gives Home Assistant access to one group."""

    url: str
    group_id: str
    member_id: str
    token: str

    @property
    def group_url(self) -> str:
        """The address of the group's API."""
        return f"{self.url}/api/groups/{self.group_id}"


_ERRORS = {
    "not-found": "invite_invalid",
    "invite-invalid": "invite_invalid",
    "group-full": "group_full",
    "too-many-requests": "too_many_requests",
}


async def _request(session: ClientSession, method: str, url: str, **kwargs: Any) -> Any:
    try:
        async with session.request(method, url, timeout=REQUEST_TIMEOUT, **kwargs) as response:
            body = await response.json()
            if response.ok:
                return body
    except (ClientError, TimeoutError, ValueError) as err:
        raise CannotConnect from err
    code = body.get("error") if isinstance(body, dict) else None
    raise SharedListsError(_ERRORS[code]) if code in _ERRORS else CannotConnect()


async def group_name(session: ClientSession, link: InviteLink) -> str:
    """Return the name of the group that a link invites to."""
    url = f"{link.url}/api/groups/{link.group_id}/preview"
    return (await _request(session, "POST", url, json={"invite": link.secret}))["name"]


async def join(session: ClientSession, link: InviteLink, name: str) -> Membership:
    """Join a group as a system instead of a person."""
    url = f"{link.url}/api/groups/{link.group_id}/join"
    body = {"invite": link.secret, "memberName": name, "automatic": True}
    answer = await _request(session, "POST", url, json=body)
    return Membership(link.url, link.group_id, answer["memberId"], answer["token"])


async def leave(session: ClientSession, me: Membership) -> None:
    """Leave the group."""
    headers = {"Authorization": f"Bearer {me.token}"}
    await _request(session, "DELETE", f"{me.group_url}/members/{me.member_id}", headers=headers)


def new_id() -> str:
    """Make an id for a new item."""
    return secrets.token_urlsafe(12)


@dataclass(eq=False)
class _Change:
    op: dict[str, Any]
    done: asyncio.Future[None] = field(
        default_factory=lambda: asyncio.get_running_loop().create_future()
    )


class Group:
    """A live copy of one group's lists."""

    def __init__(self, session: ClientSession, me: Membership, changed: Callable[[], None]) -> None:
        """Prepare the copy. `run` keeps it up to date."""
        self._session = session
        self._me = me
        self._changed = changed
        self.lists: dict[str, dict[str, Any]] = {}
        self.items: dict[str, dict[str, Any]] = {}
        self.name = ""
        # Lists that were started by voice, which voice assistants have to be able to use.
        self.started_by_voice: set[str] = set()
        # False once a connection that broke couldn't be restored at the first try.
        self.available = False
        self._seq = -1
        self._ws: ClientWebSocketResponse | None = None
        self._greeted = False
        self._waiting: list[_Change] = []
        self._in_flight: tuple[int, list[_Change]] | None = None
        self._pushes = 0
        self._pace: dict[str, Any] = {"mode": "live"}
        self._held_until = 0.0
        self._last_push = 0.0
        self._wake = asyncio.Event()

    async def change(self, *ops: dict[str, Any]) -> None:
        """Send changes and wait until the service has saved them."""
        if time.time() < self._held_until:
            raise SharedListsError("daily_limit")
        if not self.available:
            raise CannotConnect
        at = int(time.time() * 1000)
        changes = [_Change({**op, "at": at}) for op in ops]
        self._waiting += changes
        self._wake.set()
        try:
            async with asyncio.timeout(PUSH_TIMEOUT + self._batch_delay()):
                await asyncio.gather(*(change.done for change in changes))
        except TimeoutError:
            raise CannotConnect from None
        finally:
            # Whatever failed is reported to whoever asked, and never sent later.
            self._waiting = [change for change in self._waiting if change not in changes]
            for change in changes:
                change.done.cancel()

    async def run(self) -> None:
        """Stay connected until Home Assistant is removed from the group, which raises Removed."""
        failures = 0
        while True:
            self._greeted = False
            try:
                await self._connect()
            except Removed:
                self._unavailable()
                raise
            except (ClientError, OSError, TimeoutError, ValueError, KeyError) as err:
                _LOGGER.debug("The connection to %s broke: %r", self._me.url, err)
            finally:
                self._put_back()
            if self._greeted:
                failures = 0
                if self._pace["mode"] == "open":
                    await self._rest()
                    continue
            elif failures > 0 or not self.available:
                self._unavailable()
            # Random delays keep everyone from returning at the same moment after an outage.
            await asyncio.sleep(min(LONGEST_RETRY, 2**failures) * random.uniform(0.5, 1))
            failures += 1

    async def _connect(self) -> None:
        """Connect once, and return when the connection ends."""
        url = f"{self._me.group_url}/sync?client=automatic&since={self._seq}"
        protocols = ("lists.v1", f"token.{self._me.token}")
        async with self._session.ws_connect(
            url,
            protocols=protocols,
            heartbeat=PING_INTERVAL,
            max_msg_size=0,
            # ty can't read the fields of this class, which is made with attrs.
            timeout=ClientWSTimeout(ws_close=2),  # ty: ignore[unknown-argument]
        ) as ws:
            self._ws = ws
            sender: asyncio.Task[None] | None = None
            try:
                while True:
                    message = await ws.receive(timeout=self._patience())
                    if message.type is WSMsgType.TEXT:
                        self._receive(json.loads(message.data))
                        if self._greeted and sender is None:
                            sender = asyncio.create_task(self._send(ws))
                    elif ws.closed:
                        break
            except TimeoutError:
                # Expected when the service wants devices to hang up.
                if not self._greeted:
                    raise
            finally:
                self._ws = None
                if sender:
                    sender.cancel()
            if ws.close_code == CLOSE_REMOVED:
                raise Removed("removed")
            if ws.close_code == CLOSE_NO_GROUP:
                raise Removed("group_gone")

    def _patience(self) -> float | None:
        """How long to wait for the next message."""
        if not self._greeted:
            return HELLO_TIMEOUT
        idle = not self._waiting and not self._in_flight
        return HANG_UP_AFTER if self._pace["mode"] == "open" and idle else None

    async def _send(self, ws: ClientWebSocketResponse) -> None:
        """Send changes, one message at a time, for as long as the connection lasts."""
        try:
            while True:
                self._wake.clear()
                if self._in_flight or not self._waiting:
                    await self._wake.wait()
                    continue
                await asyncio.sleep(self._batch_delay())
                changes = self._waiting[:OPS_PER_PUSH]
                if not changes:
                    continue
                self._waiting = self._waiting[OPS_PER_PUSH:]
                self._pushes += 1
                self._in_flight = (self._pushes, changes)
                self._last_push = time.monotonic()
                await ws.send_json(
                    {
                        "t": "push",
                        "id": self._pushes,
                        "now": int(time.time() * 1000),
                        "ops": [change.op for change in changes],
                    }
                )
        except (ClientError, OSError) as err:
            _LOGGER.debug("Sending to %s failed: %r", self._me.url, err)
            await ws.close()

    def _batch_delay(self) -> float:
        """How long the service wants the next message to wait."""
        if self._pace["mode"] != "batch":
            return 0
        return max(0, self._last_push + self._pace["ms"] / 1000 - time.monotonic())

    def _put_back(self) -> None:
        """Send unconfirmed changes again on the next connection. Repeating one does no harm."""
        if self._in_flight:
            unconfirmed = [change for change in self._in_flight[1] if not change.done.done()]
            self._waiting = unconfirmed + self._waiting
            self._in_flight = None

    async def _rest(self) -> None:
        """Wait until there is something to send, or it is time to look for changes."""
        self._wake.clear()
        if self._waiting:
            return
        try:
            async with asyncio.timeout(REST * random.uniform(0.9, 1.1)):
                await self._wake.wait()
        except TimeoutError:
            pass

    def _receive(self, message: dict[str, Any]) -> None:
        match message["t"]:
            case "hello":
                if message["full"]:
                    self.lists, self.items = {}, {}
                self.name = message["group"]["name"]
                self._follow(message["pace"])
                self._store(message)
                self._greeted = True
                self.available = True
                self._changed()
            case "changes":
                self._store(message)
                self._changed()
            case "group":
                self.name = message["group"]["name"]
                self._changed()
            case "ack":
                self._confirm(message)
            case "pace":
                self._follow(message["pace"])
                if self._in_flight and self._in_flight[0] == message.get("id"):
                    self._finish(dict.fromkeys(range(OPS_PER_PUSH), "daily_limit"))

    def _store(self, rows: dict[str, Any]) -> None:
        self._seq = rows["seq"]
        for kind, stored in (("lists", self.lists), ("items", self.items)):
            for row in rows[kind]:
                if row["deleted"]:
                    stored.pop(row["id"], None)
                else:
                    stored[row["id"]] = row

    def _follow(self, pace: dict[str, Any]) -> None:
        if pace["mode"] == "hold":
            self._held_until = (pace["until"] + random.random() * pace["spread"]) / 1000
        else:
            self._pace = pace

    def _confirm(self, message: dict[str, Any]) -> None:
        if self._in_flight and self._in_flight[0] == message["id"]:
            reasons = {"full": "group_full_of_items", "invalid": "change_refused"}
            self._finish({r["index"]: reasons[r["reason"]] for r in message.get("rejected", [])})

    def _finish(self, failed: dict[int, str]) -> None:
        """Tell whoever made the changes how that went. `failed` has reasons by position."""
        assert self._in_flight
        for index, change in enumerate(self._in_flight[1]):
            if change.done.done():
                continue
            if index in failed:
                change.done.set_exception(SharedListsError(failed[index]))
            else:
                change.done.set_result(None)
        self._in_flight = None
        self._wake.set()

    def _unavailable(self) -> None:
        self.available = False
        self._changed()
