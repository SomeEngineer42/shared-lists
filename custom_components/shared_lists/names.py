"""Finds and fixes names that make a voice assistant mix up a list with another to-do list."""

from dataclasses import dataclass
from itertools import combinations
import re
from typing import Any

from homeassistant.components.homeassistant.exposed_entities import (
    async_listen_entity_updates,
    async_should_expose,
)
from homeassistant.components.todo import DOMAIN as TODO_DOMAIN
from homeassistant.core import Event, HomeAssistant, State, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.event import (
    async_track_state_added_domain,
    async_track_state_removed_domain,
)
from homeassistant.helpers.start import async_at_started
from homeassistant.helpers.typing import UNDEFINED
from homeassistant.loader import IntegrationNotLoaded, async_get_loaded_integration

from .const import ASSISTANT, DOMAIN

HELP = (
    "https://github.com/SomeEngineer42/shared-lists/blob/main/docs/home-assistant.md"
    "#when-voice-uses-the-wrong-list"
)


def _names(hass: HomeAssistant, state: State, entry: er.RegistryEntry | None) -> list[str]:
    """Return every name that Home Assistant's assistants know a list by."""
    if entry is None:
        return [state.name.strip()]
    if resolve := getattr(er, "async_get_entity_aliases", None):
        return resolve(hass, entry)
    # Before Home Assistant kept the name among the aliases, it always counted.
    return [state.name.strip(), *sorted(a.strip() for a in entry.aliases if isinstance(a, str))]


def _same(name: str) -> str:
    """Compare names as Home Assistant does."""
    return name.strip().casefold()


def _similar(name: str) -> str:
    """Leave out what AI assistants vary when a name fails: "groceries", "Grocery list"."""
    words = [word for word in re.findall(r"\w+", name.casefold()) if word not in ("the", "my")]
    if len(words) > 1 and words[-1] in ("list", "lists"):
        words.pop()
    return " ".join(_singular(word) for word in words) or _same(name)


def _singular(word: str) -> str:
    if len(word) > 4 and word.endswith("ies"):
        return f"{word[:-3]}y"
    return word[:-1] if len(word) > 3 and word.endswith("s") and word[-2] != "s" else word


@callback
def find_list(hass: HomeAssistant, name: str) -> State | None:
    """Return a to-do list that already goes by this name or a similar one."""
    registry = er.async_get(hass)
    for state in hass.states.async_all(TODO_DOMAIN):
        names = [state.name, *_names(hass, state, registry.async_get(state.entity_id))]
        if _similar(name) in map(_similar, names):
            return state
    return None


@dataclass(frozen=True)
class NamedList:
    """A to-do list that voice assistants can use."""

    entity_id: str
    entry: er.RegistryEntry | None
    name: str
    names: list[str]

    @property
    def ours(self) -> bool:
        """Return whether it comes from this integration."""
        return self.entry is not None and self.entry.platform == DOMAIN

    @property
    def key(self) -> str:
        """Identify it, also after its entity id changes."""
        return self.entry.id if self.entry else self.entity_id


@dataclass(frozen=True)
class Clash:
    """One of our lists, and another list that it can be mixed up with."""

    list: NamedList
    other: NamedList
    kind: str
    # The names of the other list that are the same as or similar to ours.
    names: list[str]
    # What the other list has to be called instead, if its own name is one of them.
    new_name: str | None

    @property
    def issue_id(self) -> str:
        """Identify the repair for it."""
        return f"{self.kind}_{self.list.key}_{self.other.key}"

    @property
    def fixable(self) -> bool:
        """Return whether Home Assistant lets us change the other list's names."""
        return self.other.entry is not None

    @property
    def change(self) -> str:
        """Say what fixing it does to the other list."""
        names = [name for name in self.names if not (self.new_name and name == self.other.name)]
        steps = [f'is renamed to "{self.new_name}"'] if self.new_name else []
        if names:
            steps.append("stops answering to " + " and ".join(f'"{name}"' for name in names))
        return f'"{self.other.name}" ' + " and ".join(steps)


def _new_name(hass: HomeAssistant, other: NamedList) -> str:
    """Put where the list comes from in front of its name."""
    assert other.entry
    owner = "Home Assistant"
    if other.ours and other.entry.config_entry_id:
        if group := hass.config_entries.async_get_entry(other.entry.config_entry_id):
            owner = group.title
    elif other.entry.platform not in ("shopping_list", "local_todo"):
        try:
            owner = async_get_loaded_integration(hass, other.entry.platform).name
        except IntegrationNotLoaded:
            owner = "Other"
    return f"{owner} {other.name}"


@callback
def find_clashes(hass: HomeAssistant) -> list[Clash]:
    """Return each pair of lists that can be mixed up."""
    # Without a voice assistant there is nothing to mix up.
    if ASSISTANT not in hass.config.components:
        return []
    registry = er.async_get(hass)
    lists = []
    for state in hass.states.async_all(TODO_DOMAIN):
        entry = registry.async_get(state.entity_id)
        if (entry and entry.disabled) or not async_should_expose(hass, ASSISTANT, state.entity_id):
            continue
        names = _names(hass, state, entry)
        lists.append(NamedList(state.entity_id, entry, state.name.strip(), names))
    # Ours come first, so that a clash is about one of ours.
    lists.sort(key=lambda item: (not item.ours, item.key))
    clashes = []
    for ours, other in combinations(lists, 2):
        if not ours.ours:
            break
        similar = {_similar(name) for name in ours.names}
        if not (names := [name for name in other.names if _similar(name) in similar]):
            continue
        same = {_same(name) for name in ours.names} & {_same(name) for name in names}
        rename = other.entry is not None and other.name in names
        clashes.append(
            Clash(
                ours,
                other,
                "same_name" if same else "similar_name",
                sorted(names, key=lambda name: _same(name) not in same),
                _new_name(hass, other) if rename else None,
            )
        )
    return clashes


@callback
def fix_clash(hass: HomeAssistant, clash: Clash) -> None:
    """Take the names from the other list, and let ours answer to them."""
    registry = er.async_get(hass)
    ours, other = clash.list.entry, clash.other.entry
    if ours is None or other is None:
        return
    taken = {_same(name) for name in clash.names}
    # The list's own name can be among the aliases as something that isn't text.
    kept = [a for a in other.aliases if not (isinstance(a, str) and _same(a) in taken)]
    registry.async_update_entity(
        other.entity_id, aliases=type(other.aliases)(kept), name=clash.new_name or UNDEFINED
    )
    known = {_same(name) for name in clash.list.names}
    new = [name for name in clash.names if _same(name) not in known]
    registry.async_update_entity(ours.entity_id, aliases=type(ours.aliases)([*ours.aliases, *new]))


@callback
def check_names(hass: HomeAssistant) -> None:
    """Show a repair for each pair of lists that can be mixed up, and clear the others."""
    clashes = find_clashes(hass)
    for clash in clashes:
        ir.async_create_issue(
            hass,
            DOMAIN,
            clash.issue_id,
            is_fixable=clash.fixable,
            learn_more_url=HELP,
            severity=ir.IssueSeverity.WARNING,
            translation_key=clash.kind if clash.fixable else "unfixable_name",
            translation_placeholders={
                "list": clash.list.name,
                "other": clash.other.name,
                "name": clash.names[0],
                "change": clash.change,
            },
        )
    found = {clash.issue_id for clash in clashes}
    for domain, issue_id in list(ir.async_get(hass).issues):
        if domain == DOMAIN and issue_id not in found:
            ir.async_delete_issue(hass, DOMAIN, issue_id)


@callback
def watch_names(hass: HomeAssistant) -> None:
    """Check the names once everything has started, and again whenever they could have changed."""

    @callback
    def about_lists(data: er.EventEntityRegistryUpdatedData) -> bool:
        return data["entity_id"].startswith(f"{TODO_DOMAIN}.")

    @callback
    def check(_: Event[Any] | None = None) -> None:
        check_names(hass)

    @callback
    def started(_: HomeAssistant) -> None:
        hass.bus.async_listen(er.EVENT_ENTITY_REGISTRY_UPDATED, check, event_filter=about_lists)
        async_track_state_added_domain(hass, TODO_DOMAIN, check)
        async_track_state_removed_domain(hass, TODO_DOMAIN, check)
        async_listen_entity_updates(hass, ASSISTANT, check)
        check()

    async_at_started(hass, started)
