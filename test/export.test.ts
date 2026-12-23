import { describe, expect, it } from "vitest";
import type { Item, List } from "../src/shared/protocol";
import { buildExport, type ExportGroup } from "../src/web/export";

/** Reads an archive back through its directory, the way unzip programs do. */
function unzip(data: Uint8Array): Record<string, string> {
  const view = new DataView(data.buffer);
  const text = (from: number, length: number) =>
    new TextDecoder("utf-8", { ignoreBOM: true }).decode(data.subarray(from, from + length));
  const end = data.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const files: Record<string, string> = {};
  let at = view.getUint32(end + 16, true);
  for (let i = 0; i < view.getUint16(end + 10, true); i++) {
    const nameLength = view.getUint16(at + 28, true);
    const header = view.getUint32(at + 42, true);
    expect(view.getUint32(header, true)).toBe(0x04034b50);
    files[text(at + 46, nameLength)] = text(header + 30 + nameLength, view.getUint32(at + 24, true));
    at += 46 + nameLength;
  }
  expect(at).toBe(end);
  return files;
}

const list = (id: string, name: string): List => ({
  id,
  name,
  shopping: true,
  shopId: "s1",
  pos: 1,
  deleted: false,
});
const item = (text: string, more: Partial<Item> = {}): Item => ({
  id: text,
  listId: "l1",
  text,
  quantity: null,
  unit: "",
  note: "",
  category: "other",
  categorySource: "auto",
  done: false,
  pos: 1,
  deleted: false,
  by: "me",
  ...more,
});
const home: ExportGroup = {
  group: {
    name: "Home",
    membersCanInvite: false,
    members: [
      { id: "me", name: "Zoë", role: "owner" },
      { id: "ben", name: "Benedict", role: "member" },
    ],
  },
  myId: "me",
  lists: [list("l1", "Food")],
  items: new Map([
    [
      "l1",
      [
        item("Pasta", { quantity: 2, unit: "lb", category: "pasta-grains", note: 'The "blue", box\nor red' }),
        item("Crème", { done: true, by: "ben" }),
        item("=1+1", { by: "someone-gone" }),
      ],
    ],
  ]),
  choices: { pasta: "pasta-grains" },
  shops: [{ id: "s1", name: "Corner Market", order: ["aisle:7"], deleted: false }],
  aisles: new Map([["s1", { "category:pasta-grains": "7", "item:battery": "Tills" }]]),
  server: { joined: 0, lastActive: 1000, changesToday: 3 },
};
const source = {
  account: { name: "Zoë", email: "zoe@example.com", created: 0, sessions: [1000] },
  myName: "Zoë",
  groups: [home],
  complete: true,
};
const build = (groups = [home]) => unzip(buildExport({ ...source, groups }, new Date(0)));

describe("data export", () => {
  it("writes each list as a spreadsheet file", () => {
    expect(build()["Home - Food.csv"]).toBe(
      [
        "\uFEFFItem,Quantity,Unit,Category,Note,Done,Added by",
        'Pasta,2,lb,"Pasta, rice and grains","The ""blue"", box\nor red",no,you',
        "Crème,,,Other,,yes,another member",
        "'=1+1,,,Other,,no,unknown",
        "",
      ].join("\r\n"),
    );
  });

  it("writes everything else as JSON", () => {
    const data = JSON.parse(build()["everything.json"]!);
    expect(data).toMatchObject({
      complete: true,
      account: { email: "zoe@example.com", created: "1970-01-01T00:00:00.000Z" },
      groups: [
        {
          name: "Home",
          yourRole: "owner",
          people: 2,
          changesToday: 3,
          lists: [{ name: "Food", file: "Home - Food.csv" }],
          rememberedCategories: { pasta: "Pasta, rice and grains" },
        },
      ],
    });
    // The CSV guards against formulas, and this has the exact text.
    expect(data.groups[0].lists[0].items[2].text).toBe("=1+1");
  });

  it("never names the other people", () => {
    expect(Object.values(build()).join()).not.toMatch(/Benedict|"ben"/);
  });

  it("gives every list its own usable file name", () => {
    const lists = [list("a", "A/B: c?"), list("b", "a_b_ C_"), list("c", "🛒".repeat(100))];
    const names = Object.keys(build([{ ...home, lists, items: new Map() }]));
    expect(names).toEqual([
      "everything.json",
      "Home - A_B_ c_.csv",
      "Home - a_b_ C_ (2).csv",
      `Home - ${"🛒".repeat(73)}.csv`,
    ]);
  });

  it("works for a group this device hasn't received yet", () => {
    const empty = { ...home, group: null, lists: [], items: new Map(), choices: {}, server: null };
    expect(JSON.parse(build([empty])["everything.json"]!).groups[0].name).toBeNull();
  });
});
