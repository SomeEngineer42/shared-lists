"""The fix that Home Assistant offers for lists that a voice assistant can mix up."""

from typing import Any

from homeassistant.components.repairs import ConfirmRepairFlow, RepairsFlow
from homeassistant.core import HomeAssistant

from .names import find_clashes, fix_clash


class FixNames(ConfirmRepairFlow):
    """Asks before it changes the names."""

    async def async_step_confirm(self, user_input: dict[str, str] | None = None) -> Any:
        """Say what will change, and change it after a yes."""
        if user_input is not None:
            for clash in find_clashes(self.hass):
                if clash.issue_id == self.issue_id:
                    fix_clash(self.hass, clash)
        return await super().async_step_confirm(user_input)


async def async_create_fix_flow(
    hass: HomeAssistant, issue_id: str, data: dict[str, Any] | None
) -> RepairsFlow:
    """Start the fix."""
    return FixNames()
