"""Warns when a voice assistant could mix up a list with another to-do list."""

from itertools import combinations
import re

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

from .const import DOMAIN

ASSISTANT = "conversation"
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
    return [state.name.strip(), *sorted(alias.strip() for alias in entry.aliases)]


def _same(name: str) -> str:
    """Compare names as Home Assistant does."""
    return name.strip().casefold()


def _similar(name: str) -> str:
    """Leave out what AI assistants vary when a name fails: "groceries", "Grocery list"."""
    words = [word for word in re.findall(r"\w+", name.casefold()) if word not in ("the", "my")]
    if len(words) > 1 and words[-1] in ("list", "lists"):
        words.pop()
    return " ".join(_singular(word) for word in words)


def _singular(word: str) -> str:
    if len(word) > 4 and word.endswith("ies"):
        return f"{word[:-3]}y"
    return word[:-1] if len(word) > 3 and word.endswith("s") and word[-2] != "s" else word


@callback
def check_names(hass: HomeAssistant) -> None:
    """Show a repair for each pair of lists that can be mixed up, and clear the others."""
    found: set[str] = set()
    # Without a voice assistant there is nothing to mix up.
    if ASSISTANT in hass.config.components:
        registry = er.async_get(hass)
        lists = []
        for state in hass.states.async_all(TODO_DOMAIN):
            entry = registry.async_get(state.entity_id)
            if (entry and entry.disabled) or not async_should_expose(
                hass, ASSISTANT, state.entity_id
            ):
                continue
            ours = entry is not None and entry.platform == DOMAIN
            key = entry.id if entry else state.entity_id
            lists.append((not ours, key, state.name, _names(hass, state, entry)))
        # Ours come first, so that a repair is about one of ours.
        for (theirs, key, name, names), (_, other_key, other, others) in combinations(
            sorted(lists), 2
        ):
            if theirs:
                break
            for kind, simplify in (("same_name", _same), ("similar_name", _similar)):
                known = {simplify(text): text for text in others}
                if clash := next((text for text in names if simplify(text) in known), None):
                    issue_id = f"{kind}_{key}_{other_key}"
                    found.add(issue_id)
                    ir.async_create_issue(
                        hass,
                        DOMAIN,
                        issue_id,
                        is_fixable=False,
                        learn_more_url=HELP,
                        severity=ir.IssueSeverity.WARNING,
                        translation_key=kind,
                        translation_placeholders={
                            "list": name,
                            "other": other,
                            "name": clash,
                            "other_name": known[simplify(clash)],
                        },
                    )
                    break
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
    def check(_: Event | None = None) -> None:
        check_names(hass)

    @callback
    def started(_: HomeAssistant) -> None:
        hass.bus.async_listen(er.EVENT_ENTITY_REGISTRY_UPDATED, check, event_filter=about_lists)
        async_track_state_added_domain(hass, TODO_DOMAIN, check)
        async_track_state_removed_domain(hass, TODO_DOMAIN, check)
        async_listen_entity_updates(hass, ASSISTANT, check)
        check()

    async_at_started(hass, started)
