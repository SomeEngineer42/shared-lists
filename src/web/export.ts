import { categoryName, type CategoryId } from "../shared/categories";
import { stopAisle, stops, targetItem, type Aisles, type Stop, type Target } from "../shared/layout";
import type { AccountData, Item, List, MemberData, Shop } from "../shared/protocol";
import type { Snapshot } from "./storage";
import { zip } from "./zip";

export interface ExportGroup {
  /** Null when this device hasn't received the group yet. */
  group: Snapshot["group"] | null;
  myId: string;
  lists: List[];
  items: Map<string, Item[]>;
  choices: Record<string, CategoryId>;
  shops: Shop[];
  /** By shop id. */
  aisles: Map<string, Aisles>;
  /** What only the server knows about this person. Null when it couldn't be asked. */
  server: MemberData | null;
}

export interface ExportSource {
  account: AccountData | null;
  /** The name typed on this device. */
  myName: string;
  groups: ExportGroup[];
  /** False when the service couldn't be reached, so newer changes may be missing. */
  complete: boolean;
}

const isoTime = (time: number | null | undefined) =>
  time == null ? null : new Date(time).toISOString();

/**
 * Everything the app holds about a person: one JSON file, and a CSV file for each list. Other
 * people's items are in it because this person can see them, but never who those people are.
 */
export function buildExport(source: ExportSource, now: Date): Uint8Array<ArrayBuffer> {
  const { account } = source;
  const names = new Set<string>();
  const files: { name: string; text: string }[] = [];
  const groups = source.groups.map((entry) => {
    const { group, myId, server } = entry;
    const me = group?.members.find((m) => m.id === myId);
    // Someone who has left isn't in the list of people. It could be this person, before two
    // memberships of theirs became one.
    const addedBy = ({ by }: Item) => {
      if (by === myId) return "you";
      return group?.members.some((m) => m.id === by) ? "another member" : "unknown";
    };
    return {
      name: group?.name ?? null,
      yourName: me?.name ?? null,
      yourRole: me?.role ?? null,
      joined: isoTime(server?.joined),
      lastActive: isoTime(server?.lastActive),
      changesToday: server?.changesToday ?? null,
      people: group?.members.length ?? null,
      membersCanInvite: group?.membersCanInvite ?? null,
      lists: entry.lists.map((list) => {
        const items = entry.items.get(list.id) ?? [];
        const file = uniqueName(`${group?.name ?? "Group"} - ${list.name}`, names);
        files.push({ name: file, text: toCsv(items, addedBy) });
        return {
          name: list.name,
          shoppingList: list.shopping,
          store: entry.shops.find((s) => s.id === list.shopId)?.name ?? null,
          file,
          items: items.map((item) => ({
            text: item.text,
            quantity: item.quantity,
            unit: item.unit,
            category: categoryName(item.category),
            categoryChosenBy: item.categorySource === "person" ? "a person" : "the app",
            note: item.note,
            done: item.done,
            addedBy: addedBy(item),
          })),
        };
      }),
      stores: entry.shops.map((shop) => exportShop(shop, entry.aisles.get(shop.id) ?? {})),
      rememberedCategories: Object.fromEntries(
        Object.entries(entry.choices).map(([name, category]) => [name, categoryName(category)]),
      ),
    };
  });
  const data = {
    exported: now.toISOString(),
    complete: source.complete,
    nameOnThisDevice: source.myName || null,
    account: account && {
      name: account.name,
      email: account.email,
      signInWith: "Google",
      created: isoTime(account.created),
      signedInBrowsers: account.sessions.map((seen) => ({ lastRenewed: isoTime(seen) })),
    },
    groups,
  };
  return zip([{ name: "everything.json", text: JSON.stringify(data, null, 2) }, ...files], now);
}

function exportShop(shop: Shop, aisles: Aisles) {
  const nameOf = (target: Target | Stop) =>
    targetItem(target as Target) ?? categoryName(target.slice("category:".length) as CategoryId);
  return {
    name: shop.name,
    walkingOrder: stops(shop.order, aisles).map((stop) => {
      const aisle = stopAisle(stop);
      return aisle === null ? { category: nameOf(stop) } : { aisle };
    }),
    aisles: Object.entries(aisles).map(([target, aisle]) => ({
      [targetItem(target as Target) === null ? "category" : "item"]: nameOf(target as Target),
      aisle,
    })),
  };
}

function toCsv(items: Item[], addedBy: (item: Item) => string): string {
  const rows = [
    ["Item", "Quantity", "Unit", "Category", "Note", "Done", "Added by"],
    ...items.map((item) => [
      item.text,
      item.quantity === null ? "" : String(item.quantity),
      item.unit,
      categoryName(item.category),
      item.note,
      item.done ? "yes" : "no",
      addedBy(item),
    ]),
  ];
  // Excel reads the file as UTF-8 only when it starts with this mark.
  return "\uFEFF" + rows.map((row) => row.map(csvField).join(",") + "\r\n").join("");
}

function csvField(value: string): string {
  // Spreadsheets run text that starts like this as a formula, and anyone in a group can write one.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** A file name that works on every system and isn't taken. Some of them ignore upper and lower case. */
function uniqueName(name: string, taken: Set<string>): string {
  // oxlint-disable-next-line no-control-regex -- file names can't have control characters
  const usable = name.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, "_");
  // Counted in whole characters, so that an emoji isn't cut in half.
  // oxlint-disable-next-line typescript/no-misused-spread -- code points are close enough
  const base = [...usable].slice(0, 80).join("").trim();
  for (let n = 1; ; n++) {
    const file = `${base}${n > 1 ? ` (${n})` : ""}.csv`;
    if (taken.has(file.toLowerCase())) continue;
    taken.add(file.toLowerCase());
    return file;
  }
}
