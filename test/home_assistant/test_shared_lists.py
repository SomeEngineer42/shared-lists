"""The integration in Home Assistant, connected to a local copy of the service."""

import asyncio
from collections.abc import Callable
import time
from typing import Any

import probatio as vol
import pytest
from pytest_homeassistant.common import MockConfigEntry

from custom_components.shared_lists import api
from custom_components.shared_lists.const import DOMAIN
from custom_components.shared_lists.names import find_clashes, fix_clash
from homeassistant.components.homeassistant.const import DATA_EXPOSED_ENTITIES
from homeassistant.components.homeassistant.exposed_entities import async_expose_entity
from homeassistant.components.repairs import repairs_flow_manager
from homeassistant.config_entries import (
    SOURCE_USER,
    ConfigEntry,
    ConfigEntryState,
    ConfigFlowResult,
)
from homeassistant.core import Context, HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers import llm
from homeassistant.helpers.intent import MatchFailedError
from homeassistant.setup import async_setup_component

GROCERIES = "todo.groceries"
LIST = "list-groceries"


async def until(check: Callable[[], Any], seconds: float = 15) -> None:
    """Wait for something that happens in the background."""
    async with asyncio.timeout(seconds):
        while not check():
            await asyncio.sleep(0.02)


async def submit(hass: HomeAssistant, link: str) -> ConfigFlowResult:
    """Fill in the form for a new connection."""
    form = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    assert form["type"] is FlowResultType.FORM
    return await hass.config_entries.flow.async_configure(form["flow_id"], {"link": link})


async def connect(hass: HomeAssistant, person: Any) -> ConfigEntry:
    """Connect a group and wait until it is set up."""
    result = await submit(hass, await person.link())
    assert result["type"] is FlowResultType.CREATE_ENTRY, result
    entry = result["result"]
    await until(lambda: entry.state is ConfigEntryState.LOADED)
    await hass.async_block_till_done()
    return entry


async def act(hass: HomeAssistant, action: str, entity: str = GROCERIES, **data: Any) -> Any:
    """Run a to-do list action."""
    return await hass.services.async_call(
        "todo",
        action,
        data,
        target={"entity_id": entity},
        blocking=True,
        return_response=action == "get_items",
    )


async def shown(hass: HomeAssistant, entity: str = GROCERIES) -> list[dict[str, Any]]:
    """Return every item that Home Assistant shows."""
    status = ["needs_action", "completed"]
    return (await act(hass, "get_items", entity, status=status))[entity]["items"]


def state(hass: HomeAssistant, entity: str = GROCERIES) -> str | None:
    """Return the number of open items."""
    found = hass.states.get(entity)
    return found.state if found else None


def title(hass: HomeAssistant, entity: str = GROCERIES) -> str | None:
    """Return what Home Assistant calls a list."""
    found = hass.states.get(entity)
    return found.name if found else None


@pytest.fixture
async def ana(people: Any) -> Any:
    """Someone with a group that has a shopping list."""
    person = await people()
    await person.add_list(LIST, "Groceries")
    return person


async def test_shows_lists_and_follows_changes(hass: HomeAssistant, ana: Any) -> None:
    """Items appear, change and go as people use the app."""
    item = {"k": "item", "id": "item-pasta1", "listId": LIST, "text": "Pasta", "pos": 2}
    await ana.push({**item, "quantity": 2.5, "unit": "lb", "note": "The curly one"})
    await ana.push({"k": "item", "id": "item-milk01", "listId": LIST, "text": "Milk", "pos": 1})
    entry = await connect(hass, ana)
    assert entry.title == "Home"
    assert title(hass) == "Groceries"
    assert await shown(hass) == [
        {"uid": "item-milk01", "summary": "Milk", "status": "needs_action"},
        {
            "uid": "item-pasta1",
            "summary": "2.5 lb Pasta",
            "status": "needs_action",
            "description": "The curly one",
        },
    ]

    await ana.push({"k": "item", "id": "item-milk01", "done": True})
    await until(lambda: state(hass) == "1")
    await ana.push({"k": "item", "id": "item-pasta1", "deleted": True})
    await until(lambda: state(hass) == "0")

    await ana.add_list("list-hardware", "Hardware")
    await until(lambda: state(hass, "todo.hardware") == "0")
    await ana.push({"k": "list", "id": LIST, "name": "Food"})
    await until(lambda: title(hass) == "Food")
    await ana.push({"k": "list", "id": LIST, "deleted": True})
    await until(lambda: hass.states.get(GROCERIES) is None)
    await ana.push({"k": "list", "id": LIST, "deleted": False})
    await until(lambda: hass.states.async_entity_ids_count("todo") == 2)


async def test_changes_from_home_assistant(hass: HomeAssistant, ana: Any) -> None:
    """Whatever is done in Home Assistant reaches the app."""
    await connect(hass, ana)
    await act(hass, "add_item", item="2 lb pasta", description="The curly one")
    # Confirmed and shown by the time the action is done.
    assert state(hass) == "1"
    pasta = (await ana.items())["Pasta"]
    assert (pasta["quantity"], pasta["unit"], pasta["category"]) == (2, "lb", "pasta-grains")
    assert pasta["note"] == "The curly one"
    members = {m["id"]: m for m in (await ana.hello())["group"]["members"]}
    assert members[pasta["by"]] == {
        "id": pasta["by"],
        "name": "Home Assistant",
        "role": "member",
        "automatic": True,
    }

    await act(hass, "update_item", item="2 lb Pasta", status="completed")
    assert (await ana.items())["Pasta"] == {**pasta, "done": True}
    await act(hass, "update_item", item="2 lb Pasta", rename="3 lb penne", description=None)
    penne = (await ana.items())["Penne"]
    assert penne == {**pasta, "text": "Penne", "quantity": 3, "note": "", "done": True}

    await act(hass, "add_item", item="Eggs")
    assert [item["summary"] for item in await shown(hass)] == ["3 lb Penne", "Eggs"]
    await act(hass, "remove_completed_items")
    assert list(await ana.items()) == ["Eggs"]
    await act(hass, "remove_item", item="Eggs")
    assert await ana.items() == {}


async def test_adding_what_is_checked_off(hass: HomeAssistant, ana: Any) -> None:
    """It comes back on the list instead of being added again."""
    await connect(hass, ana)
    await act(hass, "add_item", item="Thyme", description="Dried")
    await act(hass, "update_item", item="Thyme", status="completed")
    assert state(hass) == "0"
    await act(hass, "add_item", item="thyme")
    (item,) = await shown(hass)
    assert (item["summary"], item["status"]) == ("Thyme", "needs_action")
    assert item["description"] == "Dried"


async def test_many_at_once(hass: HomeAssistant, ana: Any) -> None:
    """Changes made while others are on their way are sent together, and none is lost."""
    await connect(hass, ana)
    names = [f"Thing {n}" for n in range(100, 170)]
    await asyncio.gather(*(act(hass, "add_item", item=name) for name in names))
    assert sorted(await ana.items()) == names
    await act(hass, "remove_item", item=names)
    assert await ana.items() == {}


async def test_refused_changes(hass: HomeAssistant, ana: Any) -> None:
    """Someone who does something that isn't possible is told so, and nothing else suffers."""
    await connect(hass, ana)
    too_long, fine = await asyncio.gather(
        act(hass, "add_item", item="x" * 300),
        act(hass, "add_item", item="Milk"),
        return_exceptions=True,
    )
    assert isinstance(too_long, HomeAssistantError)
    assert too_long.translation_key == "change_refused"
    assert fine is None
    assert list(await ana.items()) == ["Milk"]


async def test_daily_limit(hass: HomeAssistant, ana: Any) -> None:
    """After too many changes in a day, Home Assistant says so. People can go on."""
    await connect(hass, ana)
    for start in range(0, 200, 50):
        await asyncio.gather(
            *(act(hass, "add_item", item=f"Thing {n}") for n in range(start, start + 50))
        )
    for _ in range(2):
        with pytest.raises(HomeAssistantError) as error:
            await act(hass, "add_item", item="One more")
        assert error.value.translation_key == "daily_limit"
    await ana.push({"k": "item", "id": "item-milk01", "listId": LIST, "text": "Milk"})
    await until(lambda: state(hass) == "201")


@pytest.mark.parametrize(
    ("link", "error"),
    [
        ("milk", "invalid_link"),
        ("http://[bad/join#abc.def", "invalid_link"),
        ("https://lists.example/g/123", "invalid_link"),
        ("{link}x", "invite_invalid"),
        ("{url}/join#abc.def", "invite_invalid"),
        ("http://127.0.0.1:1/join#abc.def", "cannot_connect"),
    ],
)
async def test_bad_links(
    hass: HomeAssistant, ana: Any, service: Any, link: str, error: str
) -> None:
    """A link that doesn't work gets an explanation, and can be corrected."""
    good = await ana.link()
    result = await submit(hass, link.format(link=good, url=service.url))
    assert result["errors"] == {"link": error}
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {"link": f"  {good}\n"}
    )
    assert result["type"] is FlowResultType.CREATE_ENTRY


async def test_same_group_twice(hass: HomeAssistant, ana: Any, people: Any) -> None:
    """A group is connected once. Another one can be connected next to it."""
    await connect(hass, ana)
    result = await submit(hass, await ana.link())
    assert result["reason"] == "already_configured"
    assert len((await ana.hello())["group"]["members"]) == 2

    other = await people("Cabin")
    await other.add_list(LIST, "Groceries")
    assert (await connect(hass, other)).title == "Cabin"
    assert hass.states.async_entity_ids_count("todo") == 2


async def test_removed_in_home_assistant(hass: HomeAssistant, ana: Any) -> None:
    """Deleting the connection leaves the group."""
    entry = await connect(hass, ana)
    await hass.config_entries.async_remove(entry.entry_id)
    assert [m["name"] for m in (await ana.hello())["group"]["members"]] == ["Ana"]


async def test_disconnected_in_the_app(hass: HomeAssistant, ana: Any, people: Any) -> None:
    """Home Assistant asks for a new link, and continues with the same entities."""
    entry = await connect(hass, ana)
    await ana.disconnect_home_assistant()
    await until(lambda: entry.state is ConfigEntryState.SETUP_ERROR)
    assert state(hass) == "unavailable"
    await until(lambda: hass.config_entries.flow.async_progress())
    (flow,) = hass.config_entries.flow.async_progress()

    other = await people("Cabin")
    result = await hass.config_entries.flow.async_configure(
        flow["flow_id"], {"link": await other.link()}
    )
    assert result["errors"] == {"link": "other_group"}
    result = await hass.config_entries.flow.async_configure(
        flow["flow_id"], {"link": await ana.link()}
    )
    assert result["reason"] == "reauth_successful"
    await until(lambda: state(hass) == "0")


async def test_group_deleted(hass: HomeAssistant, ana: Any) -> None:
    """Nothing can be done about a group that no longer exists, so nothing is asked."""
    entry = await connect(hass, ana)
    await ana.leave()
    await until(lambda: entry.state is ConfigEntryState.SETUP_ERROR)
    assert entry.error_reason_translation_key == "group_gone"
    assert not hass.config_entries.flow.async_progress()


async def test_outage(hass: HomeAssistant, ana: Any, service: Any) -> None:
    """The lists come back by themselves, with what changed in the meantime."""
    entry = await connect(hass, ana)
    service.stop()
    await until(lambda: state(hass) == "unavailable")
    with pytest.raises(api.CannotConnect):
        await entry.runtime_data.change({"k": "list", "id": LIST, "name": "Lost"})
    await asyncio.to_thread(service.start)
    await ana.push({"k": "item", "id": "item-milk01", "listId": LIST, "text": "Milk"})
    await until(lambda: state(hass) == "1", 30)
    assert title(hass) == "Groceries"


async def test_starts_without_service(hass: HomeAssistant, ana: Any, service: Any) -> None:
    """Home Assistant keeps trying if the service is away when it starts."""
    entry = await connect(hass, ana)
    assert await hass.config_entries.async_unload(entry.entry_id)
    service.stop()
    await hass.config_entries.async_setup(entry.entry_id)
    assert entry.state is ConfigEntryState.SETUP_RETRY
    await asyncio.to_thread(service.start)
    await hass.config_entries.async_reload(entry.entry_id)
    assert entry.state is ConfigEntryState.LOADED


async def test_unconfirmed_change_is_sent_again(
    hass: HomeAssistant, ana: Any, service: Any
) -> None:
    """A connection that breaks at the wrong moment loses nothing and adds nothing twice."""
    entry = await connect(hass, ana)
    group = entry.runtime_data
    confirm, group._confirm = group._confirm, lambda message: None
    adding = hass.async_create_task(act(hass, "add_item", item="Milk"))
    await until(lambda: state(hass) == "1")
    assert not adding.done()
    group._confirm = confirm
    service.stop()
    await asyncio.to_thread(service.start)
    await adding
    assert [item["text"] for item in (await ana.hello())["items"]] == ["Milk"]


@pytest.mark.parametrize("pace", ["batch", "open"])
async def test_slowed_down(
    hass: HomeAssistant, ana: Any, service: Any, pace: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Home Assistant does what the service asks when it is busy, and everything still works."""
    monkeypatch.setattr(api, "HANG_UP_AFTER", 0.2)
    service.stop()
    await asyncio.to_thread(service.start, pace)
    try:
        entry = await connect(hass, ana)
        group = entry.runtime_data
        if pace == "open":
            await until(lambda: group._ws is None)
            assert state(hass) == "0"
        else:
            group._pace["ms"] = 1500
        await act(hass, "add_item", item="Milk")
        began = time.monotonic()
        await asyncio.gather(*(act(hass, "add_item", item=name) for name in ("Eggs", "Rice")))
        if pace == "batch":
            assert time.monotonic() - began > 1
        assert sorted(await ana.items()) == ["Eggs", "Milk", "Rice"]
        assert state(hass) == "3"
    finally:
        await hass.config_entries.async_unload(entry.entry_id)
        service.stop()
        await asyncio.to_thread(service.start)


async def test_warns_about_names_that_voice_mixes_up(
    hass: HomeAssistant, ana: Any, people: Any
) -> None:
    """A repair shows up while another list has the same or a similar name, and goes when solved."""

    def repairs() -> list[tuple[str | None, dict[str, str] | None]]:
        found = ir.async_get(hass).issues.values()
        return [(i.translation_key, i.translation_placeholders) for i in found if i.active]

    async def alias(entity: str, *aliases: str) -> None:
        er.async_get(hass).async_update_entity(entity, aliases=[er.COMPUTED_NAME, *aliases])
        await hass.async_block_till_done()

    assert await async_setup_component(hass, "homeassistant", {})
    # Only whether there is a voice assistant matters here.
    hass.config.components.add("conversation")
    own = MockConfigEntry(domain="shopping_list")
    own.add_to_hass(hass)
    assert await hass.config_entries.async_setup(own.entry_id)
    entry = await connect(hass, ana)
    shopping = "todo.shopping_list"
    assert repairs() == []

    await alias(shopping, "Grocery")
    change = '"Shopping list" stops answering to "Grocery"'
    names = {"list": "Groceries", "other": "Shopping list", "name": "Grocery", "change": change}
    assert repairs() == [("similar_name", names)]
    await alias(shopping, "Grocery", "groceries")
    names["name"] = "groceries"
    names["change"] = '"Shopping list" stops answering to "groceries" and "Grocery"'
    assert repairs() == [("same_name", names)]

    async_expose_entity(hass, "conversation", shopping, False)
    await hass.async_block_till_done()
    assert repairs() == []
    async_expose_entity(hass, "conversation", shopping, True)
    await hass.async_block_till_done()
    assert len(repairs()) == 1
    await alias(shopping)
    assert repairs() == []

    # A list that is renamed in the app, and one in another group.
    await ana.push({"k": "list", "id": LIST, "name": "Shopping"})
    await until(lambda: [kind for kind, _ in repairs()] == ["similar_name"])
    await ana.push({"k": "list", "id": LIST, "name": "Groceries"})
    await until(lambda: repairs() == [])
    ben = await people()
    await ben.add_list("list-ben001", "groceries")
    await connect(hass, ben)
    assert [kind for kind, _ in repairs()] == ["same_name"]
    await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()
    assert repairs() == []


@pytest.fixture
async def voice(hass: HomeAssistant) -> None:
    """Home Assistant with what an AI assistant needs."""
    for component in ("homeassistant", "intent", "llm", "repairs"):
        assert await async_setup_component(hass, component, {})
    hass.config.components.add("conversation")


async def assistant(hass: HomeAssistant) -> llm.APIInstance:
    """Return the tools and instructions that an AI assistant gets."""
    context = llm.LLMContext("test", Context(), "en", "conversation", None)
    return await llm.async_get_api(hass, "assist", context)


async def use(hass: HomeAssistant, tool: str, **args: Any) -> llm.ToolResult:
    """Use a tool as an AI assistant does."""
    return await (await assistant(hass)).async_call_tool(llm.ToolInput(tool, args))


@pytest.fixture
async def mixed_up(hass: HomeAssistant, voice: None, ana: Any) -> str:
    """Home Assistant's own list answers to the names of Ana's list."""
    own = MockConfigEntry(domain="shopping_list")
    own.add_to_hass(hass)
    assert await hass.config_entries.async_setup(own.entry_id)
    await connect(hass, ana)
    er.async_get(hass).async_update_entity(
        "todo.shopping_list", aliases=[er.COMPUTED_NAME, "Grocery", "groceries"]
    )
    await hass.async_block_till_done()
    return "todo.shopping_list"


def aliases(hass: HomeAssistant, entity: str) -> list[str]:
    """Return the names that voice assistants know a list by."""
    entry = er.async_get(hass).async_get(entity)
    assert entry
    return er.async_get_entity_aliases(hass, entry)


async def test_fix_names_on_screen(hass: HomeAssistant, mixed_up: str) -> None:
    """The repair says what it changes, and only does it after a yes."""
    [(_, issue_id)] = ir.async_get(hass).issues
    flows = repairs_flow_manager(hass)
    form = await flows.async_init(DOMAIN, context={"issue_id": issue_id})
    assert form["type"] is FlowResultType.FORM
    assert "stops answering" in (form["description_placeholders"] or {})["change"]
    assert aliases(hass, mixed_up) == ["Shopping list", "Grocery", "groceries"]
    done = await flows.async_configure(form["flow_id"], {})
    assert done["type"] is FlowResultType.CREATE_ENTRY
    assert aliases(hass, mixed_up) == ["Shopping list"]
    assert aliases(hass, GROCERIES) == ["Groceries", "Grocery"]
    assert not ir.async_get(hass).issues


async def test_fix_names_by_voice(hass: HomeAssistant, mixed_up: str, people: Any) -> None:
    """An AI assistant is told about the names and can fix them, but only after a yes."""
    before = await shown(hass, mixed_up)
    add, fix = "todo__HassListAddItem", "shared_lists__fix_list_names"
    assert GROCERIES in (await assistant(hass)).api_prompt
    with pytest.raises(MatchFailedError):
        await use(hass, add, item="Thyme", name="Groceries")
    # After a no, the assistant can still reach the list.
    await use(hass, add, item="Salt", name=GROCERIES)
    assert (await use(hass, fix, other_list=mixed_up, person_said_yes=False)).error
    assert "groceries" in aliases(hass, mixed_up)
    assert not (await use(hass, fix, other_list=mixed_up, person_said_yes=True)).error
    for name in ("Groceries", "grocery"):
        await use(hass, add, item="Thyme", name=name)
    assert [item["summary"] for item in await shown(hass)] == ["Salt", "Thyme", "Thyme"]
    assert await shown(hass, mixed_up) == before
    after = await assistant(hass)
    assert fix not in [tool.name for tool in after.tools]
    assert "mixed up" not in after.api_prompt

    # A list whose own name clashes gets another name.
    er.async_get(hass).async_update_entity(mixed_up, name="Groceries")
    await hass.async_block_till_done()
    await use(hass, fix, other_list=mixed_up, person_said_yes=True)
    await hass.async_block_till_done()
    assert title(hass, mixed_up) == "Home Assistant Groceries"
    assert not ir.async_get(hass).issues

    # So does a list from another group.
    ben = await people()
    await ben.add_list("list-ben001", "Groceries")
    await connect(hass, ben)
    [clash] = find_clashes(hass)
    fix_clash(hass, clash)
    await hass.async_block_till_done()
    names = {state.name for state in hass.states.async_all("todo")}
    assert names == {"Groceries", "Home Groceries", "Home Assistant Groceries"}
    assert not ir.async_get(hass).issues


async def test_start_a_list_by_voice(
    hass: HomeAssistant, voice: None, ana: Any, people: Any
) -> None:
    """An AI assistant can start a list after a yes, but not a second one with the same name."""
    start = "shared_lists__start_list"
    camping = {"list_name": "Camping", "for_shopping": True, "items": ["2 lb pasta", "tent pegs"]}
    await connect(hass, ana)
    # New entities stay away from voice assistants unless someone decides otherwise.
    hass.data[DATA_EXPOSED_ENTITIES].async_set_expose_new_entities("conversation", False)
    assert start in (await assistant(hass)).api_prompt
    [tool] = [tool for tool in (await assistant(hass)).tools if tool.name == start]
    schema = vol.to_openapi(tool.parameters)["properties"]
    assert schema["list_name"].keys() == {"type", "description"}
    assert (await use(hass, start, **camping, person_said_yes=False)).error
    nameless = {"list_name": " ", "for_shopping": True, "person_said_yes": True}
    assert (await use(hass, start, **nameless)).error
    assert hass.states.get("todo.camping") is None

    result = await use(hass, start, **camping, person_said_yes=True)
    assert not result.error, result
    await until(lambda: state(hass, "todo.camping") == "2")
    await hass.async_block_till_done()
    hello = await ana.hello()
    [made] = [found for found in hello["lists"] if found["name"] == "Camping"]
    assert made["shopping"]
    items = [item for item in hello["items"] if item["listId"] == made["id"]]
    assert {(item["text"], item["quantity"], item["unit"]) for item in items} == {
        ("Pasta", 2, "lb"),
        ("Tent pegs", None, ""),
    }
    await use(hass, "todo__HassListAddItem", item="Rope", name="camping")
    await until(lambda: state(hass, "todo.camping") == "3")

    again = await use(
        hass, start, list_name="my camping list", for_shopping=True, person_said_yes=True
    )
    assert again.error and "todo.camping" in str(again.data["error"])
    async_expose_entity(hass, "conversation", "todo.camping", False)
    hidden = await use(hass, start, **camping, person_said_yes=True)
    assert hidden.error and "Expose" in str(hidden.data["error"])

    # With two groups of the same name, the assistant has to pick one.
    ben = await people()
    await connect(hass, ben)
    assert '"Home", "Home 2"' in (await assistant(hass)).api_prompt
    chores = {"list_name": "Chores", "for_shopping": False, "person_said_yes": True}
    with pytest.raises(vol.Invalid):
        await use(hass, start, **chores)
    assert not (await use(hass, start, **chores, group="Home 2")).error
    names = [{found["name"] for found in (await who.hello())["lists"]} for who in (ana, ben)]
    assert sorted("Chores" in found for found in names) == [False, True]
