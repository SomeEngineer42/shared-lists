import { NUMBER, splitAmount, toNumber, type Amount } from "./amounts";
import { choiceKey } from "./categories";
import type { Item } from "./protocol";

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Splits what someone typed on a shopping list into a name and an amount. */
export function readTyped(typed: string): Amount {
  const amount = splitAmount(typed);
  // Phones capitalize the start of a line, which was the amount: "2 lb pasta".
  return amount.quantity === null ? amount : { ...amount, text: capitalized(amount.text) };
}

/**
 * The same for an item that was shown as one line, such as "2 wheels Brie", and changed there. Its
 * unit may be one that only the person who wrote it knows, so it is looked for first.
 */
export function readRetyped(typed: string, unit: string): Amount {
  if (unit) {
    const escaped = unit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const [, number, text] =
      new RegExp(`^(?:${NUMBER}\\s*)?${escaped}\\s+(.+)$`, "i").exec(typed) ?? [];
    const quantity = number ? toNumber(number) : null;
    if (text && (quantity !== null || !number)) return { text: capitalized(text), quantity, unit };
  }
  return readTyped(typed);
}

/**
 * The item that comes back when someone adds a name that is already checked off, so that the list
 * doesn't fill up with a checked-off one for every time it was bought. The last one if there are more.
 */
export function findDone<T extends Pick<Item, "text" | "done" | "pos">>(
  items: readonly T[],
  text: string,
): T | undefined {
  // Names without letters or numbers, such as an emoji, have no key.
  const name = (of: string) => choiceKey(of) || of;
  return items
    .filter((item) => item.done && name(item.text) === name(text))
    .sort((a, b) => a.pos - b.pos)
    .at(-1);
}
