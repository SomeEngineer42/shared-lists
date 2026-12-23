import { useEffect, useRef, useState } from "preact/hooks";
import { CATEGORIES, categoryName } from "../../shared/categories";
import {
  aisleName,
  categoryTarget,
  stopAisle,
  stops,
  targetItem,
  type Aisles,
  type Stop,
  type Target,
} from "../../shared/layout";
import { LIMITS } from "../../shared/limits";
import type { Shop } from "../../shared/protocol";
import { Missing } from "../app";
import type { GroupClient } from "../group-client";
import { Icon, LineForm, SyncNote } from "../parts";
import { go, links } from "../router";
import { change, deleteShop, setAisle } from "../store";

export const stopName = (stop: Stop) => {
  const aisle = stopAisle(stop);
  return aisle === null
    ? categoryName(CATEGORIES.find((c) => categoryTarget(c.id) === stop)!.id)
    : aisleName(aisle);
};

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Where a shop's aisles and walking order are set. `listId` is the list it was opened from. */
export function ShopPage(props: { group: GroupClient; listId: string; shopId: string }) {
  const { group, listId, shopId } = props;
  const shop = group.view.shops.find((s) => s.id === shopId);
  if (!shop) return group.snapshot ? <Missing /> : <main class="page">Loading…</main>;

  const aisles = group.view.aisles.get(shop.id)!;
  const back = links.list(group.id, listId);
  const items = (Object.keys(aisles) as Target[])
    .flatMap((target) => targetItem(target) ?? [])
    .sort((a, b) => a.localeCompare(b));
  const row = (target: Target, label: string) => (
    <AisleRow
      key={target}
      label={label}
      value={aisles[target] ?? ""}
      onChange={(typed) => setAisle(group, shop, target, typed)}
    />
  );
  return (
    <main class="page">
      <nav class="top">
        <a href={back} class="icon-button" aria-label="Back to the list">
          <Icon name="back" />
        </a>
      </nav>
      <h1>{shop.name}</h1>
      <SyncNote groups={[group]} />

      <section>
        <h2>Aisles</h2>
        <p class="quiet">
          Fill in the ones you know. Leave out places without a number, like a deli counter.
        </p>
        <ul class="rows aisles">
          {CATEGORIES.map(({ id, name }) => row(categoryTarget(id), name))}
        </ul>
      </section>

      <section>
        <h2>Items with their own aisle</h2>
        {items.length > 0 && (
          <ul class="rows aisles">
            {items.map((item) => row(`item:${item}`, capitalized(item)))}
          </ul>
        )}
        <p class="quiet">
          For something that isn’t with the rest of its category, tap it on your list and set its
          aisle there.
        </p>
      </section>

      <section>
        <h2>Walking order</h2>
        <p class="quiet">
          Drag these into the order you walk the store. Your list follows the same order.
        </p>
        <WalkingOrder group={group} shop={shop} aisles={aisles} />
      </section>

      <section>
        <h2>Store name</h2>
        <LineForm
          key={shop.name}
          label="Store name"
          button="Rename"
          value={shop.name}
          maxLength={LIMITS.shopName}
          onSubmit={(name) => change(group, { k: "shop", id: shop.id, name })}
        />
      </section>
      <button
        type="button"
        class="button danger"
        onClick={() => {
          go(back, { replace: true });
          deleteShop(group, shop);
        }}
      >
        Delete this store
      </button>
    </main>
  );
}

function AisleRow(props: { label: string; value: string; onChange: (typed: string) => void }) {
  /** What is being typed, or null when the field shows what is saved. */
  const [typed, setTyped] = useState<string | null>(null);
  const save = () => {
    if (typed !== null && typed !== props.value) props.onChange(typed);
    setTyped(null);
  };
  // Going back on a phone can close the page without leaving the field first.
  const latest = useRef(save);
  latest.current = save;
  useEffect(() => () => latest.current(), []);
  return (
    <li>
      <label>
        <span class="name">{props.label}</span>
        <input
          value={typed ?? props.value}
          maxLength={LIMITS.aisle}
          placeholder="Aisle"
          enterkeyhint="next"
          autocomplete="off"
          onInput={(event) => setTyped(event.currentTarget.value)}
          onBlur={save}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            const next = event.currentTarget.closest("li")!.nextElementSibling;
            const input = next?.querySelector("input");
            if (input) input.focus();
            else event.currentTarget.blur();
          }}
        />
      </label>
    </li>
  );
}

interface Drag {
  from: number;
  to: number;
  /** How far the row has moved from where it was, in pixels. */
  offset: number;
  height: number;
}

/** How close to the edge of the screen a dragged row makes the page scroll. */
const SCROLL_EDGE = 90;

function WalkingOrder({ group, shop, aisles }: { group: GroupClient; shop: Shop; aisles: Aisles }) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const endDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => endDrag.current?.(), []);
  const current = stops(shop.order, aisles);
  // Someone else's change must not move rows around under a finger.
  const frozen = useRef(current);
  if (!drag) frozen.current = current;
  const order = frozen.current;

  const move = (from: number, to: number) => {
    if (to < 0 || to >= order.length || to === from) return;
    const next = [...order];
    next.splice(to, 0, ...next.splice(from, 1));
    change(group, { k: "shop", id: shop.id, order: next });
  };

  const start = (from: number, down: PointerEvent) => {
    if (down.button !== 0 || endDrag.current) return;
    const rows = [...list.current!.children].map((row) => {
      const { top, height } = row.getBoundingClientRect();
      return { middle: top + scrollY + height / 2, height };
    });
    const startY = down.clientY + scrollY;
    let pointer = down.clientY;
    let latest: Drag = { from, to: from, offset: 0, height: rows[from]!.height };
    const update = () => {
      const offset = pointer + scrollY - startY;
      // Rows make way once the leading edge of the dragged one is past their middle.
      const edge = rows[from]!.middle + offset + (Math.sign(offset) * latest.height) / 2;
      const above = rows.filter((row, i) => i !== from && row.middle < edge).length;
      latest = { ...latest, to: above, offset };
      setDrag(latest);
    };
    let frame = requestAnimationFrame(function scroll() {
      const past = Math.min(0, pointer - SCROLL_EDGE) + Math.max(0, pointer - innerHeight + SCROLL_EDGE);
      if (past !== 0) {
        scrollBy(0, past / 6);
        update();
      }
      frame = requestAnimationFrame(scroll);
    });
    const onMove = (event: PointerEvent) => {
      if (event.pointerId !== down.pointerId) return;
      pointer = event.clientY;
      update();
    };
    const end = (event?: PointerEvent) => {
      if (event && event.pointerId !== down.pointerId) return;
      cancelAnimationFrame(frame);
      removeEventListener("pointermove", onMove);
      removeEventListener("pointerup", end);
      removeEventListener("pointercancel", end);
      endDrag.current = null;
      setDrag(null);
      if (event?.type === "pointerup") move(from, latest.to);
    };
    addEventListener("pointermove", onMove);
    addEventListener("pointerup", end);
    addEventListener("pointercancel", end);
    endDrag.current = end;
    setDrag(latest);
  };

  const shift = (index: number) => {
    if (!drag) return 0;
    if (index === drag.from) return drag.offset;
    if (index > drag.from && index <= drag.to) return -drag.height;
    if (index < drag.from && index >= drag.to) return drag.height;
    return 0;
  };

  return (
    <ul class={drag ? "rows walk dragging" : "rows walk"} ref={list}>
      {order.map((stop, index) => {
        const name = stopName(stop);
        const inside = contents(stop, aisles);
        return (
          <li
            key={stop}
            data-stop={stop}
            class={drag?.from === index ? "dragged" : ""}
            style={{ transform: drag ? `translateY(${shift(index)}px)` : "" }}
          >
            <span class="name">
              {name}
              {inside && <small>{inside}</small>}
            </span>
            <button
              type="button"
              class="handle"
              aria-label={`Move ${name}`}
              title="Drag, or use the up and down arrow keys"
              onPointerDown={(event) => start(index, event)}
              onKeyDown={(event) => {
                const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
                if (!step) return;
                event.preventDefault();
                move(index, index + step);
                // Moving the row in the page can take the focus away.
                requestAnimationFrame(() =>
                  list.current
                    ?.querySelector<HTMLElement>(`[data-stop="${CSS.escape(stop)}"] .handle`)
                    ?.focus(),
                );
              }}
            >
              <Icon name="drag" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** What is in an aisle, such as "Snacks and sweets, Batteries". */
function contents(stop: Stop, aisles: Aisles): string {
  const aisle = stopAisle(stop);
  if (aisle === null) return "";
  const categories = CATEGORIES.filter(({ id }) => aisles[categoryTarget(id)] === aisle);
  const items = (Object.keys(aisles) as Target[])
    .filter((target) => aisles[target] === aisle)
    .flatMap((target) => targetItem(target) ?? []);
  return [...categories.map((c) => c.name), ...items.sort().map(capitalized)].join(", ");
}
