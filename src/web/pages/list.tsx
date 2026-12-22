import { useEffect, useState } from "preact/hooks";
import { showAmount } from "../../shared/amounts";
import { CATEGORIES, choiceKey, type CategoryId } from "../../shared/categories";
import { LIMITS } from "../../shared/limits";
import type { Item, List } from "../../shared/protocol";
import { Missing } from "../app";
import type { GroupClient, NewOp } from "../group-client";
import { Dialog, Icon, LineForm, SyncNote } from "../parts";
import { go, links } from "../router";
import { addItem, categoryFor, change, deleteItems, deleteList } from "../store";

export function ListPage({ group, listId }: { group: GroupClient; listId: string }) {
  const [editing, setEditing] = useState<Item | null>(null);
  const [options, setOptions] = useState(false);
  const list = group.view.lists.find((l) => l.id === listId);
  if (!list) return group.snapshot ? <Missing /> : <main class="page">Loading…</main>;

  const items = group.view.items.get(listId)!;
  const open = items.filter((item) => !item.done);
  const done = items.filter((item) => item.done);
  const row = (item: Item) => (
    <ItemRow key={item.id} group={group} item={item} onEdit={() => setEditing(item)} />
  );

  return (
    <main class="page list-page">
      <nav class="top">
        <a href={links.home} class="icon-button" aria-label="My lists">
          <Icon name="back" />
        </a>
        <a class="people" href={links.group(group.id)}>
          <Icon name="people" />
          {group.snapshot?.group.name}
        </a>
        <button
          type="button"
          class="icon-button"
          aria-label="List options"
          onClick={() => setOptions(true)}
        >
          <Icon name="more" />
        </button>
      </nav>
      <h1>{list.name}</h1>
      <SyncNote groups={[group]} />

      {items.length === 0 && <p class="empty">Nothing here yet. Add the first item below.</p>}
      {items.length > 0 && open.length === 0 && <p class="empty">All done.</p>}
      {sections(list, open).map(({ id, name, items }) => (
        <section key={id} class="category" aria-label={name || undefined}>
          {name && <h2>{name}</h2>}
          <ul class="items">{items.map(row)}</ul>
        </section>
      ))}
      {done.length > 0 && (
        <details class="done">
          <summary>
            <Icon name="chevron" />
            Completed ({done.length})
          </summary>
          <ul class="items">{done.map(row)}</ul>
          <button type="button" class="text-button" onClick={() => deleteItems(group, done)}>
            Delete completed items
          </button>
        </details>
      )}

      <AddItem group={group} list={list} />

      {editing && (
        <EditItem group={group} list={list} item={editing} onClose={() => setEditing(null)} />
      )}
      {options && (
        <Dialog title="List options" onClose={() => setOptions(false)}>
          <LineForm
            label="List name"
            button="Rename"
            value={list.name}
            maxLength={LIMITS.listName}
            onSubmit={(name) => {
              change(group, { k: "list", id: list.id, name });
              setOptions(false);
            }}
          />
          <label class="switch">
            <input
              type="checkbox"
              checked={list.shopping}
              onChange={(event) => {
                change(group, { k: "list", id: list.id, shopping: event.currentTarget.checked });
              }}
            />
            <span>
              Shopping list
              <small>Sorts items into categories and picks out amounts like “2 lb”.</small>
            </span>
          </label>
          <button
            type="button"
            class="button danger"
            onClick={() => {
              go(links.home, { replace: true });
              deleteList(group, list);
            }}
          >
            Delete this list
          </button>
        </Dialog>
      )}
    </main>
  );
}

/** Splits a shopping list by category. Headings only appear once there is something to sort. */
function sections(list: List, items: Item[]): { id: string; name: string; items: Item[] }[] {
  if (!list.shopping || items.every((item) => item.category === "other")) {
    return items.length > 0 ? [{ id: "all", name: "", items }] : [];
  }
  return CATEGORIES.map(({ id, name }) => ({
    id,
    name,
    items: items.filter((item) => item.category === id),
  })).filter((section) => section.items.length > 0);
}

function ItemRow(props: { group: GroupClient; item: Item; onEdit: () => void }) {
  const { group, item } = props;
  const amount = showAmount(item);
  return (
    <li data-id={item.id} class={item.done ? "is-done" : ""}>
      <label class="tick">
        <input
          type="checkbox"
          checked={item.done}
          aria-label={item.text}
          onChange={(event) => {
            change(group, { k: "item", id: item.id, done: event.currentTarget.checked });
          }}
        />
      </label>
      <button type="button" class="item-text" onClick={props.onEdit}>
        <span>{item.text}</span>
        {item.note && <small>{item.note}</small>}
      </button>
      {amount && <span class="amount">{amount}</span>}
    </li>
  );
}

function AddItem({ group, list }: { group: GroupClient; list: List }) {
  const [text, setText] = useState("");
  const [added, setAdded] = useState<string | null>(null);
  useEffect(() => {
    // Items are sorted into categories, so a new one may land out of sight.
    document.querySelector(`[data-id="${added}"]`)?.scrollIntoView({ block: "nearest" });
  }, [added]);
  return (
    <div class="add-item">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const id = text.trim() && addItem(group, list, text.trim());
          if (!id) return;
          setText("");
          setAdded(id);
        }}
      >
        <input
          aria-label="Add an item"
          placeholder={list.shopping ? "Add an item, like 2 lb pasta" : "Add an item"}
          value={text}
          maxLength={LIMITS.itemText}
          onInput={(event) => setText(event.currentTarget.value)}
          enterkeyhint="done"
          autocomplete="off"
        />
        <button class="add-button" aria-label="Add" disabled={!text.trim()}>
          <Icon name="plus" />
        </button>
      </form>
    </div>
  );
}

function EditItem(props: { group: GroupClient; list: List; item: Item; onClose: () => void }) {
  const { group, list, item, onClose } = props;
  const [text, setText] = useState(item.text);
  const [quantity, setQuantity] = useState(item.quantity === null ? "" : String(item.quantity));
  const [unit, setUnit] = useState(item.unit);
  const [note, setNote] = useState(item.note);
  const [picked, setPicked] = useState<CategoryId | null>(null);
  const addedBy = group.snapshot?.group.members.find((m) => m.id === item.by);
  const name = text.trim();
  // Until someone picks a category, it follows the name.
  const category =
    picked ??
    (item.categorySource === "auto" && name !== item.text ? categoryFor(group, name) : item.category);

  const save = () => {
    // Only what was edited is sent, so it can't undo someone else's change to another field.
    const newQuantity = quantity === "" ? null : Math.round(Number(quantity) * 100) / 100;
    const edits = {
      ...(name !== item.text && { text: name }),
      ...(newQuantity !== item.quantity && { quantity: newQuantity }),
      ...(unit.trim() !== item.unit && { unit: unit.trim() }),
      ...(note.trim() !== item.note && { note: note.trim() }),
      ...((picked || category !== item.category) && {
        category,
        categorySource: picked ? ("person" as const) : ("auto" as const),
      }),
    };
    const ops: NewOp[] = [];
    if (Object.keys(edits).length > 0) ops.push({ k: "item", id: item.id, ...edits });
    const key = choiceKey(name);
    if (picked && key && group.view.choices[key] !== picked) {
      ops.push({ k: "choice", id: key, category: picked });
    }
    if (ops.length > 0) change(group, ...ops);
    onClose();
  };

  return (
    <Dialog title="Edit item" onClose={onClose}>
      <form
        class="stack"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <label>
          Item
          <input
            value={text}
            maxLength={LIMITS.itemText}
            onInput={(event) => setText(event.currentTarget.value)}
            autocomplete="off"
            required
          />
        </label>
        <div class="pair">
          <label>
            Quantity
            <input
              type="number"
              inputMode="decimal"
              value={quantity}
              min={LIMITS.minQuantity}
              max={LIMITS.maxQuantity}
              step="0.01"
              onInput={(event) => setQuantity(event.currentTarget.value)}
            />
          </label>
          <label>
            Unit
            <input
              value={unit}
              maxLength={LIMITS.itemUnit}
              placeholder="lb, boxes"
              onInput={(event) => setUnit(event.currentTarget.value)}
              autocomplete="off"
              autocapitalize="none"
            />
          </label>
        </div>
        {list.shopping && (
          <label>
            Category
            <select
              value={category}
              onChange={(event) => setPicked(event.currentTarget.value as CategoryId)}
            >
              {CATEGORIES.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
            {picked && <small>Your group’s lists will remember this for {name}.</small>}
          </label>
        )}
        <label>
          Note
          <textarea
            value={note}
            rows={3}
            maxLength={LIMITS.itemNote}
            onInput={(event) => setNote(event.currentTarget.value)}
          />
        </label>
        {addedBy && addedBy.id !== group.credentials.memberId && (
          <p class="quiet">Added by {addedBy.name}</p>
        )}
        <div class="actions">
          <button
            type="button"
            class="button danger"
            onClick={() => {
              deleteItems(group, [item]);
              onClose();
            }}
          >
            Delete
          </button>
          <button class="button" disabled={!name}>
            Save
          </button>
        </div>
      </form>
    </Dialog>
  );
}
