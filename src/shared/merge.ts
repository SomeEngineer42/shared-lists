import type { Choice, Item, List, Op, Place, Shop } from "./protocol";

/** When each field last changed. A newer change to one field never undoes a change to another. */
export type Stamps = Record<string, number>;
export type Stamped<T> = T & { stamps: Stamps };

const LIST_FIELDS = ["name", "shopping", "shopId", "pos", "deleted"] as const;
const SHOP_FIELDS = ["name", "order", "deleted"] as const;
const ITEM_FIELDS = [
  "text",
  "quantity",
  "unit",
  "note",
  "category",
  "categorySource",
  "done",
  "pos",
  "deleted",
] as const;

const same = (a: unknown, b: unknown) =>
  a === b || (Array.isArray(a) && JSON.stringify(a) === JSON.stringify(b));

function apply<T extends object>(
  row: Stamped<T>,
  op: Op,
  fields: readonly string[],
  at: number,
): Stamped<T> | null {
  const next = { ...row, stamps: { ...row.stamps } } as Record<string, unknown> & { stamps: Stamps };
  const patch = op as unknown as Record<string, unknown>;
  let changed = false;
  for (const field of fields) {
    const value = patch[field];
    if (value === undefined || same(value, next[field]) || at < (row.stamps[field] ?? 0)) continue;
    next[field] = value;
    next.stamps[field] = at;
    changed = true;
  }
  return changed ? (next as Stamped<T>) : null;
}

function created(fields: readonly string[], at: number): Stamps {
  return Object.fromEntries(fields.map((field) => [field, at]));
}

/**
 * Applies a change to a list. Returns null when nothing changes, either because the change is older
 * than what is stored or because it refers to a list that doesn't exist.
 */
export function mergeList(
  row: Stamped<List> | undefined,
  op: Extract<Op, { k: "list" }>,
  at: number,
): Stamped<List> | null {
  if (row) return apply(row, op, LIST_FIELDS, at);
  if (op.name === undefined) return null;
  return {
    id: op.id,
    name: op.name,
    shopping: op.shopping ?? true,
    shopId: op.shopId ?? null,
    pos: op.pos ?? 0,
    deleted: op.deleted ?? false,
    stamps: created(LIST_FIELDS, at),
  };
}

/** The same as mergeList, for an item. `by` is the member making the change. */
export function mergeItem(
  row: Stamped<Item> | undefined,
  op: Extract<Op, { k: "item" }>,
  at: number,
  by: string,
): Stamped<Item> | null {
  if (row) {
    const guess = op.categorySource === "auto" && row.categorySource === "person";
    const { category: _, categorySource: __, ...rest } = op;
    return apply(row, guess ? rest : op, ITEM_FIELDS, at);
  }
  if (op.text === undefined || op.listId === undefined) return null;
  return {
    id: op.id,
    listId: op.listId,
    text: op.text,
    quantity: op.quantity ?? null,
    unit: op.unit ?? "",
    note: op.note ?? "",
    category: op.category ?? "other",
    categorySource: op.categorySource ?? "auto",
    done: op.done ?? false,
    pos: op.pos ?? 0,
    deleted: op.deleted ?? false,
    by,
    stamps: created(ITEM_FIELDS, at),
  };
}

export function mergeChoice(
  row: Stamped<Choice> | undefined,
  op: Extract<Op, { k: "choice" }>,
  at: number,
): Stamped<Choice> | null {
  if (row) return apply(row, op, ["category"], at);
  return { id: op.id, category: op.category, stamps: { category: at } };
}

export function mergeShop(
  row: Stamped<Shop> | undefined,
  op: Extract<Op, { k: "shop" }>,
  at: number,
): Stamped<Shop> | null {
  if (row) return apply(row, op, SHOP_FIELDS, at);
  if (op.name === undefined) return null;
  return {
    id: op.id,
    name: op.name,
    order: op.order ?? [],
    deleted: op.deleted ?? false,
    stamps: created(SHOP_FIELDS, at),
  };
}

export function mergePlace(
  row: Stamped<Place> | undefined,
  op: Extract<Op, { k: "place" }>,
  at: number,
): Stamped<Place> | null {
  if (row) return apply(row, op, ["aisle"], at);
  return { id: op.id, aisle: op.aisle, stamps: { aisle: at } };
}
