"""Shared lists in Home Assistant."""

import asyncio

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import CONF_TOKEN, CONF_URL, Platform
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import (
    ConfigEntryAuthFailed,
    ConfigEntryError,
    ConfigEntryNotReady,
)
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.typing import ConfigType

from .api import CannotConnect, Group, Membership, Removed, SharedListsError, leave
from .const import CONF_GROUP_ID, CONF_MEMBER_ID, DOMAIN, LOGGER, signal_changed
from .names import watch_names

type SharedListsConfigEntry = ConfigEntry[Group]

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)
PLATFORMS = [Platform.TODO]
# After this the setup is tried again later, so that a slow service doesn't hold up the start.
FIRST_ANSWER_TIMEOUT = 25


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Watch for lists that a voice assistant could mix up, across all groups."""
    watch_names(hass)
    return True


def _membership(entry: ConfigEntry) -> Membership:
    return Membership(
        entry.data[CONF_URL],
        entry.data[CONF_GROUP_ID],
        entry.data[CONF_MEMBER_ID],
        entry.data[CONF_TOKEN],
    )


async def async_setup_entry(hass: HomeAssistant, entry: SharedListsConfigEntry) -> bool:
    """Connect to a group."""
    ready = asyncio.Event()

    @callback
    def changed() -> None:
        ready.set()
        async_dispatcher_send(hass, signal_changed(entry.entry_id))

    group = Group(async_get_clientsession(hass), _membership(entry), changed)
    task = entry.async_create_background_task(hass, group.run(), f"{DOMAIN} {entry.title}")
    waiting = asyncio.ensure_future(ready.wait())
    await asyncio.wait(
        (task, waiting), timeout=FIRST_ANSWER_TIMEOUT, return_when=asyncio.FIRST_COMPLETED
    )
    waiting.cancel()
    if task.done():
        err = task.exception()
        if isinstance(err, Removed) and err.reason == "removed":
            raise ConfigEntryAuthFailed(translation_domain=DOMAIN, translation_key="removed")
        if isinstance(err, Removed):
            raise ConfigEntryError(translation_domain=DOMAIN, translation_key="group_gone")
        raise err or RuntimeError("The connection ended without a reason")
    if not group.available:
        task.cancel()
        raise ConfigEntryNotReady(translation_domain=DOMAIN, translation_key="cannot_connect")

    @callback
    def ended(finished: asyncio.Task[None]) -> None:
        if finished.cancelled():
            return
        if not isinstance(err := finished.exception(), Removed):
            LOGGER.error("The connection stopped because of a fault", exc_info=err)
        # Setting it up again finds out why, and tells the person what to do.
        hass.config_entries.async_schedule_reload(entry.entry_id)

    task.add_done_callback(ended)
    entry.runtime_data = group
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: SharedListsConfigEntry) -> bool:
    """Disconnect. The background task ends with the entry."""
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)


async def async_remove_entry(hass: HomeAssistant, entry: SharedListsConfigEntry) -> None:
    """Leave the group, so that Home Assistant doesn't stay in its list of people."""
    try:
        await leave(async_get_clientsession(hass), _membership(entry))
    except CannotConnect:
        LOGGER.warning(
            "Couldn't tell the service that Home Assistant left %s. An owner can disconnect it in"
            " the app",
            entry.title,
        )
    except SharedListsError as err:
        LOGGER.debug("Leaving %s: %s", entry.title, err)
