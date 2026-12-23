import { NUMBER, splitAmount, toNumber, type Amount } from "./amounts";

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
