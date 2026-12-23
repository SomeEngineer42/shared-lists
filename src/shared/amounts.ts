import { LIMITS } from "./limits";

export interface Amount {
  text: string;
  quantity: number | null;
  unit: string;
}

/** Units that can follow the number directly, as in "500g flour". */
const MEASURES =
  "lbs?|pounds?|oz|ounces?|g|grams?|kg|kilos?|ml|cl|l|liters?|litres?|gal|gallons?|qts?|quarts?|pts?|pints?";

/** Things you count. "2 cans soup" has a unit, but "2 can openers" doesn't, so number must agree. */
const COUNTED: Record<string, string> = {
  bag: "bags",
  bottle: "bottles",
  box: "boxes",
  bunch: "bunches",
  can: "cans",
  carton: "cartons",
  case: "cases",
  clove: "cloves",
  container: "containers",
  cup: "cups",
  dozen: "dozen",
  head: "heads",
  jar: "jars",
  loaf: "loaves",
  pack: "packs",
  package: "packages",
  packet: "packets",
  roll: "rolls",
  slice: "slices",
  stick: "sticks",
  tin: "tins",
  tub: "tubs",
  tube: "tubes",
};

/** Words that make a leading number part of the name: "7 up", "5 hour energy", "3 in 1 oil". */
const PART_OF_NAME = /^(up|hour|hr|minute|min|day|week|month|year|in|percent|ply|way|pm|am|inch|ft|foot|grain|bean|layer|cheese)\b/i;

export const NUMBER = String.raw`(\d+\s+\d+/\d+|\d+/\d+|\d*\.?\d+)`;
const LEADING = new RegExp(`^${NUMBER}(?:\\s*[x×]\\s+|\\s+)(.+)$`, "i");
const ATTACHED = new RegExp(`^${NUMBER}\\s*(${MEASURES})\\.?\\s+(?:of\\s+)?(.+)$`, "i");
const TRAILING = /^(.+?)\s+[x×]\s*(\d+)$/i;

export function toNumber(text: string): number | null {
  let total = 0;
  for (const part of text.trim().split(/\s+/)) {
    const [top, bottom] = part.split("/").map(Number);
    total += bottom === undefined ? top! : top! / bottom;
  }
  const rounded = Math.round(total * 100) / 100;
  return rounded >= LIMITS.minQuantity && rounded <= LIMITS.maxQuantity ? rounded : null;
}

/** Splits "2 lb pasta" into its parts. Leaves the text alone whenever the number may belong to it. */
export function splitAmount(input: string): Amount {
  const whole: Amount = { text: input, quantity: null, unit: "" };

  const attached = ATTACHED.exec(input);
  if (attached) {
    const quantity = toNumber(attached[1]!);
    return quantity === null
      ? whole
      : { text: attached[3]!, quantity, unit: attached[2]!.toLowerCase() };
  }

  const trailing = TRAILING.exec(input);
  if (trailing) {
    const quantity = toNumber(trailing[2]!);
    return quantity === null ? whole : { text: trailing[1]!, quantity, unit: "" };
  }

  const leading = LEADING.exec(input);
  if (!leading) return whole;
  const quantity = toNumber(leading[1]!);
  const rest = leading[2]!;
  if (quantity === null || PART_OF_NAME.test(rest)) return whole;

  const [, word = "", name = ""] = /^(\S+)\s+(?:of\s+)?(.+)$/i.exec(rest) ?? [];
  const unit = word.toLowerCase();
  const isUnit =
    quantity > 1 ? Object.values(COUNTED).includes(unit) : Object.hasOwn(COUNTED, unit);
  if (name && isUnit) return { text: name, quantity, unit };
  // Without a unit, a large number is more likely a name or a model: "409 cleaner".
  return quantity <= 99 ? { text: rest, quantity, unit: "" } : whole;
}

export const showAmount = ({ quantity, unit }: { quantity: number | null; unit: string }) =>
  quantity === null ? unit : `${quantity}${unit && ` ${unit}`}`;
