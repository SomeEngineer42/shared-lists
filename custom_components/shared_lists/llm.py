"""Lets an AI voice assistant offer to start a list, and to fix lists that it can mix up.

Home Assistant only loads this if it has AI assistants.
"""

from typing import Any, override

import probatio

from homeassistant.components.homeassistant.exposed_entities import async_should_expose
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

from .api import Group, SharedListsError, new_id
from .const import ASSISTANT, DOMAIN
from .names import Clash, find_clashes, find_list, fix_clash

LONGEST_NAME = 60
MOST_ITEMS = 40


def _error(text: str) -> ToolResult:
    return ToolResult(data={"error": text}, error=True)


@callback
def _groups(hass: HomeAssistant) -> dict[str, Group]:
    """Return the connected groups by a name that is different for each."""
    groups: dict[str, Group] = {}
    for entry in hass.config_entries.async_loaded_entries(DOMAIN):
        group: Group = entry.runtime_data
        name, count = group.name, 1
        while name in groups:
            count += 1
            name = f"{group.name} {count}"
        groups[name] = group
    return groups


class StartList(Tool):
    """Starts a list in a group."""

    name = f"{DOMAIN}__start_list"
    title = "Start a new shared list"
    description = (
        "Starts a new list in the Shared lists app, for everyone in the group, and puts items on"
        " it. Only use it after the person said yes to a new list with this name, or when they"
        " asked for a new list themselves."
    )
    annotations = ToolAnnotations(destructive=False, open_world=False)
    integration = DOMAIN

    def __init__(self, groups: dict[str, Group]) -> None:
        """Ask for a group only if there is a choice."""
        self._groups = groups
        # This is always among the assistant's tools, and some AI services refuse every request if
        # one tool has a rule that they don't know. So the lengths are checked later.
        parameters: dict[Any, Any] = {
            probatio.Required(
                "list_name", description='What the person called it, without the word "list"'
            ): str,
            probatio.Required(
                "for_shopping",
                description="True for things to buy, false for tasks and anything else",
            ): bool,
            probatio.Optional(
                "items", description='What to put on it, such as "milk" or "2 lb pasta"'
            ): [str],
            probatio.Required(
                "person_said_yes",
                description="Whether the person agreed to a new list with this name",
            ): bool,
        }
        if len(groups) > 1:
            parameters[
                probatio.Required("group", description="The group of people to share it with")
            ] = probatio.In(list(groups))
        self.parameters = probatio.Schema(parameters)

    @override
    async def async_call(
        self, hass: HomeAssistant, tool_input: ToolInput, llm_context: LLMContext
    ) -> ToolResult:
        """Start the list."""
        data = self.parameters(tool_input.tool_args)
        if not data["person_said_yes"]:
            return _error("Ask the person first")
        name = data["list_name"].strip()
        items = [item.strip() for item in data.get("items", []) if item.strip()]
        if not 0 < len(name) <= LONGEST_NAME:
            return _error(f"The name needs 1 to {LONGEST_NAME} characters")
        if len(items) > MOST_ITEMS:
            return _error(f"Start it with at most {MOST_ITEMS} items, and add the rest afterwards")
        if existing := find_list(hass, name):
            if async_should_expose(hass, ASSISTANT, existing.entity_id):
                return _error(
                    f'There already is a list called "{existing.name}". Use that one, with'
                    f" {existing.entity_id} as its name"
                )
            return _error(
                f'There already is a list called "{existing.name}", but voice assistants can\'t use'
                " it. The person can turn that on under Settings, Voice assistants, Expose"
            )
        group = (
            self._groups[data["group"]] if "group" in data else next(iter(self._groups.values()))
        )
        list_id = new_id()
        last = max((other["pos"] for other in group.lists.values()), default=0)
        group.started_by_voice.add(list_id)
        try:
            await group.change(
                {
                    "k": "list",
                    "id": list_id,
                    "name": name,
                    "shopping": data["for_shopping"],
                    "pos": max(0, last) + 1,
                },
                *(
                    {
                        "k": "item",
                        "id": new_id(),
                        "listId": list_id,
                        "typed": item[:1].upper() + item[1:],
                        "pos": position,
                    }
                    for position, item in enumerate(items, 1)
                ),
            )
        except SharedListsError as err:
            if list_id in group.lists:
                return _error(f'The list "{name}" was started, but not every item was added')
            return _error(f"The list wasn't started: {err.reason.replace('_', ' ')}")
        return ToolResult(data={"started": name, "group": group.name, "items_added": items})


def _about_new_lists(groups: dict[str, Group]) -> str:
    text = (
        "When the person names a to-do list to add something to, only use a list that goes by"
        " that name, and pass its name exactly as it is listed. Capitals, plurals and words like"
        ' "my" or "list" don\'t matter. If no list goes by that name, do not try other names and do'
        " not put the item on another list. Ask, in one short question, whether to start a new"
        " list with the name they said. If an existing list is probably what they meant, because"
        " it means the same or sounds alike, name it in that question, for example: \"There's no"
        ' Warehouse list. Should I start one, or did you mean Costco?" After a yes to a new list,'
        f" call {StartList.name} with the items they wanted on it. If they ask for a new list"
        " themselves, that is a yes."
    )
    if len(groups) > 1:
        names = ", ".join(f'"{name}"' for name in groups)
        text += (
            f" New lists are shared with one of these groups: {names}. Ask which one in the same"
            " question, unless they said it."
        )
    return text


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
            return _error("Ask the person first")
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
    """Return the tools for what can be done now."""
    if api_id != LLM_API_ASSIST or llm_context.assistant != ASSISTANT:
        return None
    if not (groups := _groups(hass)):
        return None
    tools: list[Tool] = [StartList(groups)]
    prompts = [_about_new_lists(groups)]
    if clashes := [clash for clash in find_clashes(hass) if clash.fixable]:
        tools.append(FixListNames(clashes))
        prompts += [
            "Some to-do lists have names that can be mixed up:",
            *(_explain(clash) for clash in clashes),
            "When the person uses one of these names to add, check off, remove or read items, do"
            " not pick a list yourself and do not try other names. First say that two lists go by"
            " that name and ask, in one short question, whether to make the fix. After a yes, call"
            f" {FixListNames.name} and then do what they asked. After a no, ask which list they"
            " mean and use its entity id as the list name.",
        ]
    return LLMTools(tools=tools, prompt="\n".join(prompts))
