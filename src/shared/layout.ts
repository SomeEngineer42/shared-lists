import { CATEGORIES, choiceKey, guessCategory, isCategory, type CategoryId } from "./categories";
import { LIMITS } from "./limits";

/**
 * Where things are in a shop. A stop is one place on the way through it: either an aisle, or a
 * category that has no aisle of its own, such as the bakery counter.
 */
export type Stop = `aisle:${string}` | `category:${CategoryId}`;

/** What an aisle is recorded for: a whole category, or one item name as written by `choiceKey`. */
export type Target = `category:${CategoryId}` | `item:${string}`;

export const categoryTarget = (category: CategoryId): Target => `category:${category}`;
export const itemTarget = (text: string): Target => `item:${choiceKey(text)}`;
export const placeId = (shopId: string, target: Target) => `${shopId}/${target}`;

const after = (prefix: string, value: string) =>
  value.startsWith(prefix) ? value.slice(prefix.length) : null;

/** The aisle of a stop, or null when it is a category. */
export const stopAisle = (stop: Stop): string | null => after("aisle:", stop);
export const targetItem = (target: Target): string | null => after("item:", target);

/** The form in which an aisle is stored: "aisle  7 " becomes "7". Empty means no aisle. */
export const cleanAisle = (typed: string): string =>
  typed
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^aisle (?=.)/i, "");

export const isAisle = (value: unknown): value is string =>
  typeof value === "string" && value.length <= LIMITS.aisle && cleanAisle(value) === value;

export function isStop(value: unknown): value is Stop {
  if (typeof value !== "string") return false;
  const aisle = after("aisle:", value);
  return aisle === null ? isCategory(after("category:", value)) : aisle !== "" && isAisle(aisle);
}

export function isTarget(value: string): value is Target {
  const item = after("item:", value);
  if (item === null) return isCategory(after("category:", value));
  return item !== "" && item.length <= LIMITS.itemText && choiceKey(item) === item;
}

/** "7" is shown as "Aisle 7", but "Back wall" speaks for itself. */
export const aisleName = (aisle: string) => (/^(\d|[a-z]$)/i.test(aisle) ? `Aisle ${aisle}` : aisle);

/** The aisles recorded for one shop. */
export type Aisles = Partial<Record<Target, string>>;

/** The aisle for an item: its own if it has one, or else that of its category. Empty if unknown. */
export const aisleFor = (aisles: Aisles, text: string, category: CategoryId): string =>
  aisles[itemTarget(text)] || aisles[categoryTarget(category)] || "";

export function stopFor(aisles: Aisles, text: string, category: CategoryId): Stop {
  const aisle = aisleFor(aisles, text, category);
  return aisle ? `aisle:${aisle}` : `category:${category}`;
}

const isNumbered = (stop: Stop) => /^aisle:\d/.test(stop);
const compare = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

/**
 * Every stop in a shop, in walking order. `order` is what people arranged by hand. It may be behind
 * on what was added or removed since, so new aisles go next to the closest number, and until there
 * is one, where the things in them were.
 */
export function stops(order: readonly Stop[], aisles: Aisles): Stop[] {
  const all = [...new Set(order)];
  CATEGORIES.forEach(({ id }, index) => {
    if (all.includes(`category:${id}`)) return;
    const previous = CATEGORIES[index - 1];
    all.splice(previous ? all.indexOf(`category:${previous.id}`) + 1 : 0, 0, `category:${id}`);
  });

  const targets = Object.keys(aisles) as Target[];
  const used = new Set(targets.filter((t) => aisles[t]).map((t): Stop => `aisle:${aisles[t]!}`));
  const numbered = all.filter((stop) => used.has(stop) && isNumbered(stop));
  // Some people walk from the highest aisle to the lowest.
  const direction = compare(numbered[0] ?? "", numbered.at(-1) ?? "") > 0 ? -1 : 1;
  const missing = [...used]
    .filter((stop) => !all.includes(stop))
    .sort((a, b) => compare(a, b) * direction);
  for (const stop of missing) {
    all.splice(placeFor(stop, all, aisles, used, direction), 0, stop);
  }
  return all.filter((stop) =>
    stopAisle(stop) === null ? !aisles[stop as Target] : used.has(stop),
  );
}

function placeFor(
  stop: Stop,
  all: Stop[],
  aisles: Aisles,
  used: Set<Stop>,
  direction: number,
): number {
  if (isNumbered(stop)) {
    const others = all
      .filter((other) => used.has(other) && isNumbered(other))
      .sort((a, b) => compare(a, b) * direction);
    const before = others.filter((other) => compare(other, stop) * direction < 0).at(-1);
    if (before) return all.indexOf(before) + 1;
    if (others[0]) return all.indexOf(others[0]);
  }
  const inside = (Object.keys(aisles) as Target[]).filter((t) => aisles[t] === stopAisle(stop));
  const positions = inside.map((target) => {
    const item = targetItem(target);
    return item === null
      ? all.indexOf(target as Stop)
      : all.indexOf(`category:${guessCategory(item)}`) + 1;
  });
  return Math.min(...positions);
}
