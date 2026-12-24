"""Connects a group with its invite link."""

from collections.abc import Mapping
from typing import Any

import voluptuous as vol

from homeassistant.config_entries import ConfigFlow, ConfigFlowResult
from homeassistant.const import CONF_TOKEN, CONF_URL
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .api import InviteLink, Membership, SharedListsError, group_name, join
from .const import CONF_GROUP_ID, CONF_LINK, CONF_MEMBER_ID, DOMAIN, MEMBER_NAME


def _data(me: Membership) -> dict[str, str]:
    return {
        CONF_URL: me.url,
        CONF_GROUP_ID: me.group_id,
        CONF_MEMBER_ID: me.member_id,
        CONF_TOKEN: me.token,
    }


class SharedListsConfigFlow(ConfigFlow, domain=DOMAIN):
    """Asks for an invite link."""

    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Connect a group."""
        errors = {}
        if user_input is not None:
            session = async_get_clientsession(self.hass)
            try:
                link = InviteLink.parse(user_input[CONF_LINK])
                await self.async_set_unique_id(link.group_id)
                self._abort_if_unique_id_configured()
                name = await group_name(session, link)
                me = await join(session, link, MEMBER_NAME)
            except SharedListsError as err:
                errors[CONF_LINK] = err.reason
            else:
                return self.async_create_entry(title=name, data=_data(me))
        return self._form("user", user_input, errors)

    async def async_step_reauth(self, entry_data: Mapping[str, Any]) -> ConfigFlowResult:
        """Start again after an owner disconnected Home Assistant."""
        return await self.async_step_reauth_confirm()

    async def async_step_reauth_confirm(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Connect the same group with a new link."""
        entry = self._get_reauth_entry()
        errors = {}
        if user_input is not None:
            try:
                link = InviteLink.parse(user_input[CONF_LINK])
                if link.group_id != entry.unique_id:
                    raise SharedListsError("other_group")
                me = await join(async_get_clientsession(self.hass), link, MEMBER_NAME)
            except SharedListsError as err:
                errors[CONF_LINK] = err.reason
            else:
                return self.async_update_reload_and_abort(entry, data=_data(me))
        return self._form("reauth_confirm", user_input, errors, {"group": entry.title})

    def _form(
        self,
        step_id: str,
        user_input: dict[str, Any] | None,
        errors: dict[str, str],
        placeholders: dict[str, str] | None = None,
    ) -> ConfigFlowResult:
        schema = vol.Schema({vol.Required(CONF_LINK): str})
        return self.async_show_form(
            step_id=step_id,
            # Home Assistant takes both kinds of schema, and older versions only have this one.
            data_schema=self.add_suggested_values_to_schema(schema, user_input),  # ty: ignore[invalid-argument-type]
            errors=errors,
            description_placeholders=placeholders,
        )
