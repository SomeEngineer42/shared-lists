import { choiceKey, isCategory } from "./categories";
import { isAisle, isStop, isTarget } from "./layout";
import { LIMITS } from "./limits";
import type { ClientMessage, Op } from "./protocol";

type Check = (value: unknown) => boolean;

const isId: Check = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{10,32}$/.test(v);
const isNumber: Check = (v) => typeof v === "number" && Number.isFinite(v);
const isBoolean: Check = (v) => typeof v === "boolean";
const isName = (max: number): Check => (v) =>
  typeof v === "string" && v.length <= max && v.trim() !== "";

const LIST: Record<string, Check> = {
  k: (v) => v === "list",
  id: isId,
  at: isNumber,
  name: isName(LIMITS.listName),
  shopping: isBoolean,
  shopId: (v) => v === null || isId(v),
  pos: isNumber,
  deleted: isBoolean,
};

const ITEM: Record<string, Check> = {
  k: (v) => v === "item",
  id: isId,
  at: isNumber,
  listId: isId,
  text: isName(LIMITS.itemText),
  typed: isName(LIMITS.itemText),
  quantity: (v) =>
    v === null ||
    (isNumber(v) && (v as number) >= LIMITS.minQuantity && (v as number) <= LIMITS.maxQuantity),
  unit: (v) => typeof v === "string" && v.length <= LIMITS.itemUnit,
  category: isCategory,
  categorySource: (v) => v === "auto" || v === "person",
  note: (v) => typeof v === "string" && v.length <= LIMITS.itemNote,
  done: isBoolean,
  pos: isNumber,
  deleted: isBoolean,
};

const CHOICE: Record<string, Check> = {
  k: (v) => v === "choice",
  id: (v) => isName(LIMITS.itemText)(v) && choiceKey(v as string) === v,
  at: isNumber,
  category: isCategory,
};

const SHOP: Record<string, Check> = {
  k: (v) => v === "shop",
  id: isId,
  at: isNumber,
  name: isName(LIMITS.shopName),
  order: (v) => Array.isArray(v) && v.length <= LIMITS.stopsPerShop && v.every(isStop),
  deleted: isBoolean,
};

const PLACE: Record<string, Check> = {
  k: (v) => v === "place",
  id: (v) => {
    if (typeof v !== "string") return false;
    const slash = v.indexOf("/");
    return isId(v.slice(0, slash)) && isTarget(v.slice(slash + 1));
  },
  at: isNumber,
  aisle: isAisle,
};

const CHECKS: Record<string, Record<string, Check>> = {
  list: LIST,
  item: ITEM,
  choice: CHOICE,
  shop: SHOP,
  place: PLACE,
};

/** Accepts only the known fields, so the service can't be used to store anything but lists. */
export function isOp(value: unknown): value is Op {
  if (typeof value !== "object" || value === null) return false;
  const op = value as Record<string, unknown>;
  const checks = typeof op.k === "string" && Object.hasOwn(CHECKS, op.k) ? CHECKS[op.k] : null;
  if (!checks || op.id === undefined || op.at === undefined) return false;
  if (!Object.entries(op).every(([key, v]) => Object.hasOwn(checks, key) && checks[key]!(v))) {
    return false;
  }
  if (op.k === "choice") return op.category !== undefined;
  if (op.k === "place") return op.aisle !== undefined;
  // Both would say what the item is called.
  if (op.typed !== undefined && (op.text !== undefined || op.category !== undefined)) return false;
  return (op.category === undefined) === (op.categorySource === undefined);
}

/** Checks the envelope only. Each change is checked with isOp, so one bad change can't block the rest. */
export function parseMessage(
  data: string,
): (Omit<ClientMessage, "ops"> & { ops: unknown[] }) | null {
  if (data.length > LIMITS.messageLength) return null;
  let msg: Record<string, unknown> | null;
  try {
    msg = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof msg !== "object" || msg === null || msg.t !== "push") return null;
  if (!isNumber(msg.id) || !isNumber(msg.now) || !Array.isArray(msg.ops)) return null;
  if (msg.ops.length === 0 || msg.ops.length > LIMITS.opsPerPush) return null;
  return { t: "push", id: msg.id as number, now: msg.now as number, ops: msg.ops };
}

/** Trims a name typed by a person. Returns null if it is empty, too long or not text. */
export function cleanName(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name !== "" && name.length <= max ? name : null;
}
