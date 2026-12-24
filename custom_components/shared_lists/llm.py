"""Lets an AI voice assistant offer to fix lists that it can mix up.

Home Assistant only loads this if it has AI assistants. The assistant gets the tool and the
instructions only while there is something to fix.
"""

from typing import override

import probatio

from homeassistant.components.llm import LLMTools
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.llm import (
    LLM_API_ASSIST,
    LLMContext,
    Tool,
    ToolAnnotations,
    ToolInput,
    ToolResult,
)

from .const import DOMAIN
from .names import ASSISTANT, Clash, find_clashes, fix_clash


def _explain(clash: Clash) -> str:
    names = ", ".join(f'"{name}"' for name in dict.fromkeys([*clash.list.names, *clash.names]))
    return (
        f'- {names} can mean "{clash.list.name}" from the Shared lists app ({clash.list.entity_id})'
        f' or another list, "{clash.other.name}" ({clash.other.entity_id}).'
        f" The fix: {clash.change}, and those names then always mean the one from Shared lists."
    )


class FixListNames(Tool):
    """Changes the names of the other list."""

    name = f"{DOMAIN}__fix_list_names"
    title = "Fix mixed-up list names"
    description = (
        "Changes the names of another to-do list, so that a name always means the list from the"
        " Shared lists app. Items stay where they are. Only use it after the person said yes to"
        " the change."
    )
    annotations = ToolAnnotations(destructive=False, idempotent=True, open_world=False)
    integration = DOMAIN

    def __init__(self, clashes: list[Clash]) -> None:
        """Offer the lists that have a problem."""
        self.parameters = probatio.Schema(
            {
                probatio.Required(
                    "other_list", description="Entity id of the list whose names change"
                ): probatio.In(list(dict.fromkeys(clash.other.entity_id for clash in clashes))),
                probatio.Required(
                    "person_said_yes",
                    description="Whether the person was asked about this change and agreed",
                ): bool,
            }
        )

    @override
    async def async_call(
        self, hass: HomeAssistant, tool_input: ToolInput, llm_context: LLMContext
    ) -> ToolResult:
        """Make the change."""
        data = self.parameters(tool_input.tool_args)
        if not data["person_said_yes"]:
            return ToolResult(data={"error": "Ask the person first"}, error=True)
        changes = []
        # Fixing one can solve or change the next, so look again each time.
        while clash := next(
            (
                clash
                for clash in find_clashes(hass)
                if clash.fixable and clash.other.entity_id == data["other_list"]
            ),
            None,
        ):
            if clash.change in changes:
                break
            fix_clash(hass, clash)
            changes.append(clash.change)
        return ToolResult(data={"changed": changes})


@callback
def async_get_tools(hass: HomeAssistant, llm_context: LLMContext, api_id: str) -> LLMTools | None:
    """Return the tool while there are lists that can be mixed up."""
    if api_id != LLM_API_ASSIST or llm_context.assistant != ASSISTANT:
        return None
    if not (clashes := [clash for clash in find_clashes(hass) if clash.fixable]):
        return None
    prompt = "\n".join(
        [
            "Some to-do lists have names that can be mixed up:",
            *(_explain(clash) for clash in clashes),
            "When the person uses one of these names to add, check off, remove or read items, do"
            " not pick a list yourself and do not try other names. First say that two lists go by"
            " that name and ask, in one short question, whether to make the fix. After a yes, call"
            f" {FixListNames.name} and then do what they asked. After a no, ask which list they"
            " mean and use its entity id as the list name.",
        ]
    )
    return LLMTools(tools=[FixListNames(clashes)], prompt=prompt)
