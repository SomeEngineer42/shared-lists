"""Each list as a to-do list."""

from typing import Any

from homeassistant.components.homeassistant.exposed_entities import async_expose_entity
from homeassistant.components.todo import (
    TodoItem,
    TodoItemStatus,
    TodoListEntity,
    TodoListEntityFeature,
)
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import SharedListsConfigEntry
from .api import Group, SharedListsError, new_id
from .const import ASSISTANT, DOMAIN, signal_changed

PARALLEL_UPDATES = 0


async def async_setup_entry(
    hass: HomeAssistant,
    entry: SharedListsConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Add an entity for each list, and keep up with lists that come and go."""
    group = entry.runtime_data
    known: set[str] = set()

    def unique_id(list_id: str) -> str:
        # A private copy of a group has lists with the same ids.
        return f"{entry.unique_id}_{list_id}"

    @callback
    def update() -> None:
        registry = er.async_get(hass)
        current = {unique_id(list_id) for list_id in group.lists}
        for entity in er.async_entries_for_config_entry(registry, entry.entry_id):
            if entity.unique_id not in current:
                registry.async_remove(entity.entity_id)
        new = [list_id for list_id in group.lists if list_id not in known]
        known.clear()
        known.update(group.lists)
        async_add_entities(
            SharedList(group, list_id, unique_id(list_id), entry.entry_id) for list_id in new
        )

    entry.async_on_unload(async_dispatcher_connect(hass, signal_changed(entry.entry_id), update))
    update()


def _line(item: dict[str, Any]) -> str:
    """Write an item the way people type it: "2 lb Pasta"."""
    quantity = item["quantity"]
    amount = "" if quantity is None else f"{quantity:.10g}"
    return " ".join(part for part in (amount, item["unit"], item["text"]) if part)


class SharedList(TodoListEntity):
    """One list."""

    _attr_has_entity_name = True
    _attr_should_poll = False
    _attr_supported_features = (
        TodoListEntityFeature.CREATE_TODO_ITEM
        | TodoListEntityFeature.UPDATE_TODO_ITEM
        | TodoListEntityFeature.DELETE_TODO_ITEM
        | TodoListEntityFeature.SET_DESCRIPTION_ON_ITEM
    )

    def __init__(self, group: Group, list_id: str, unique_id: str, entry_id: str) -> None:
        """Show what is in the list now."""
        self._group = group
        self._list_id = list_id
        self._entry_id = entry_id
        self._attr_unique_id = unique_id
        self._read()

    async def async_added_to_hass(self) -> None:
        """Follow changes."""
        signal = signal_changed(self._entry_id)
        self.async_on_remove(async_dispatcher_connect(self.hass, signal, self._update))
        if self._list_id in self._group.started_by_voice:
            self._group.started_by_voice.discard(self._list_id)
            async_expose_entity(self.hass, ASSISTANT, self.entity_id, True)
        self._read()

    @callback
    def _update(self) -> None:
        if self._list_id in self._group.lists:
            self._read()
            self.async_write_ha_state()

    def _read(self) -> None:
        self._attr_available = self._group.available
        self._attr_name = self._group.lists[self._list_id]["name"]
        self._attr_todo_items = [
            TodoItem(
                uid=item["id"],
                summary=_line(item),
                status=TodoItemStatus.COMPLETED if item["done"] else TodoItemStatus.NEEDS_ACTION,
                description=item["note"] or None,
            )
            for item in self._items()
        ]

    def _items(self) -> list[dict[str, Any]]:
        items = [item for item in self._group.items.values() if item["listId"] == self._list_id]
        return sorted(items, key=lambda item: (item["pos"], item["id"]))

    async def _change(self, *ops: dict[str, Any]) -> None:
        try:
            await self._group.change(*ops)
        except SharedListsError as err:
            raise HomeAssistantError(translation_domain=DOMAIN, translation_key=err.reason) from err

    async def async_create_todo_item(self, item: TodoItem) -> None:
        """Add an item. The service works out its amount and category."""
        last = max((other["pos"] for other in self._items()), default=0)
        await self._change(
            {
                "k": "item",
                "id": new_id(),
                "listId": self._list_id,
                "typed": item.summary,
                "note": item.description or "",
                "done": item.status == TodoItemStatus.COMPLETED,
                "pos": max(0, last) + 1,
            }
        )

    async def async_update_todo_item(self, item: TodoItem) -> None:
        """Send what is different, so that other people's changes to the rest are kept."""
        before = self._group.items.get(item.uid or "")
        if before is None:
            raise HomeAssistantError(translation_domain=DOMAIN, translation_key="item_gone")
        changes: dict[str, Any] = {}
        if item.summary and item.summary != _line(before):
            changes["typed"] = item.summary
        if (note := item.description or "") != before["note"]:
            changes["note"] = note
        if (done := item.status == TodoItemStatus.COMPLETED) != before["done"]:
            changes["done"] = done
        if changes:
            await self._change({"k": "item", "id": item.uid, **changes})

    async def async_delete_todo_items(self, uids: list[str]) -> None:
        """Delete items."""
        await self._change(*({"k": "item", "id": uid, "deleted": True} for uid in uids))
