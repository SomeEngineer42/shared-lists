"""Runs the real service locally, so that the integration is tested against what it talks to."""

from collections.abc import AsyncGenerator, Callable, Generator
import json
import os
from pathlib import Path
import re
import signal
import socket
import subprocess
import time
from typing import Any, Self
import urllib.request

from aiohttp import ClientSession
import pytest
import pytest_socket

ROOT = Path(__file__).parents[2]
# One for each process, so that the tests can run side by side with -n.
CONFIG = ROOT / f"wrangler.ha-test-{os.getpid()}.jsonc"


@pytest.fixture(autouse=True)
def _custom_integrations(enable_custom_integrations: None, socket_enabled: None) -> None:
    """Let Home Assistant find custom_components, and let the tests reach the local service."""


class Service:
    """A local copy of the service that can be stopped and started again."""

    def __init__(self, data: Path) -> None:
        """Pick a free port."""
        # Home Assistant's tests block every socket unless a test asks for them.
        pytest_socket.enable_socket()
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.port = s.getsockname()[1]
        self.url = f"http://127.0.0.1:{self.port}"
        self._data = data
        self._process: subprocess.Popen[bytes] | None = None

    def start(self, pace: str = "live") -> None:
        """Start, and wait until it answers."""
        command = ["npx", "wrangler", "dev", "--config", CONFIG.name, "--port", str(self.port)]
        command += ["--ip", "127.0.0.1"]
        command += ["--persist-to", str(self._data), "--var", f"PACE:{pace}"]
        command += ["--show-interactive-dev-session=false", "--inspector-port=0"]
        self._process = subprocess.Popen(
            command, cwd=ROOT, stdout=subprocess.DEVNULL, start_new_session=True
        )
        for _ in range(150):
            try:
                urllib.request.urlopen(self.url, timeout=1).close()
            except OSError:
                time.sleep(0.2)
            else:
                return
        raise RuntimeError("The service didn't start")

    def stop(self) -> None:
        """Stop it."""
        if self._process:
            os.killpg(self._process.pid, signal.SIGKILL)
            self._process.wait()
            self._process = None


@pytest.fixture(scope="session")
def _config() -> Generator[None]:
    # Every test has the same address, so the limits per address would get in the way.
    text = (ROOT / "wrangler.jsonc").read_text()
    changed = re.sub(r'"limit": \d+', '"limit": 10000', text)
    CONFIG.write_text(changed)
    yield
    CONFIG.unlink()


@pytest.fixture(scope="module")
def service(_config: None, tmp_path_factory: pytest.TempPathFactory) -> Generator[Service]:
    """Run the service."""
    running = Service(tmp_path_factory.mktemp("service"))
    running.start()
    yield running
    running.stop()


class Person:
    """Someone who uses the app."""

    def __init__(self, session: ClientSession, url: str, me: dict[str, str]) -> None:
        """Remember who they are."""
        self._session = session
        self._me = me
        self._api = f"{url}/api/groups/{me['groupId']}"
        self._url = url

    @classmethod
    async def create(cls, session: ClientSession, url: str, group: str = "Home") -> Self:
        """Start a group."""
        body = {"name": group, "memberName": "Ana"}
        async with session.post(f"{url}/api/groups", json=body) as response:
            return cls(session, url, await response.json())

    async def call(self, method: str, path: str) -> Any:
        """Use the group's API."""
        headers = {"Authorization": f"Bearer {self._me['token']}"}
        async with self._session.request(method, self._api + path, headers=headers) as response:
            assert response.ok, await response.text()
            return await response.json()

    async def link(self) -> str:
        """Get an invite link, as the app shows it."""
        secret = (await self.call("POST", "/invite"))["secret"]
        return f"{self._url}/join#{self._me['groupId']}.{secret}"

    async def _talk(self, ops: list[dict[str, Any]]) -> dict[str, Any]:
        protocols = ("lists.v1", f"token.{self._me['token']}")
        async with self._session.ws_connect(f"{self._api}/sync", protocols=protocols) as ws:
            hello = await ws.receive_json()
            if ops:
                now = int(time.time() * 1000)
                ops = [{"at": now, **op} for op in ops]
                await ws.send_json({"t": "push", "id": 1, "now": now, "ops": ops})
                while (answer := await ws.receive_json())["t"] != "ack":
                    pass
                assert "rejected" not in answer, answer
            return hello

    async def push(self, *ops: dict[str, Any]) -> None:
        """Change something."""
        await self._talk(list(ops))

    async def add_list(self, list_id: str, name: str, **more: Any) -> None:
        """Add a list."""
        await self.push({"k": "list", "id": list_id, "name": name, "pos": 1, **more})

    async def hello(self) -> dict[str, Any]:
        """Get everything there is in the group."""
        return await self._talk([])

    async def items(self) -> dict[str, dict[str, Any]]:
        """Get the items by name."""
        return {item["text"]: item for item in (await self.hello())["items"]}

    async def disconnect_home_assistant(self) -> None:
        """Remove Home Assistant in the app."""
        members = (await self.hello())["group"]["members"]
        home = next(m for m in members if m.get("automatic"))
        await self.call("DELETE", f"/members/{home['id']}")

    async def leave(self) -> None:
        """Leave the group, which deletes it if nobody else is in it."""
        await self.call("DELETE", f"/members/{self._me['memberId']}")


@pytest.fixture
async def people(service: Service) -> AsyncGenerator[Callable[..., Any]]:
    """Start groups on the service."""
    async with ClientSession() as session:

        async def create(group: str = "Home") -> Person:
            return await Person.create(session, service.url, group)

        yield create


def pytest_report_header() -> str:
    """Say which version of the integration is tested."""
    manifest = json.loads((ROOT / "custom_components/shared_lists/manifest.json").read_text())
    return f"shared_lists {manifest['version']}"
