import { describe, expect, it } from "vitest";
import { CATEGORIES } from "../src/shared/categories";
import {
  aisleFor,
  aisleName,
  cleanAisle,
  isStop,
  isTarget,
  stopFor,
  stops,
  type Stop,
} from "../src/shared/layout";

const category = (id: string) => `category:${id}` as Stop;
const plain = CATEGORIES.map((c) => category(c.id));

describe("walking order", () => {
  it("starts as the usual order of a supermarket", () => {
    expect(stops([], {})).toEqual(plain);
  });

  it("puts the first aisle where its category was, and others next to it by number", () => {
    const order = stops([], {
      "category:breakfast": "2",
      "category:snacks": "10",
      "category:household": "9",
      "category:canned": "2",
    });
    const start = order.indexOf("aisle:2");
    expect(order.slice(start - 1, start + 4)).toEqual([
      category("dairy-eggs"),
      "aisle:2",
      "aisle:9",
      "aisle:10",
      category("pasta-grains"),
    ]);
    expect(order).not.toContain(category("canned"));
    expect(order).toHaveLength(CATEGORIES.length - 4 + 3);
  });

  it("keeps an order made by hand and fits new aisles into it", () => {
    const order: Stop[] = ["aisle:5", "aisle:3", category("produce"), "aisle:1"];
    const aisles = {
      "category:snacks": "5",
      "category:drinks": "3",
      "category:frozen": "1",
      "category:baby": "2",
      "category:pets": "6",
    } as const;
    const numbered = stops(order, aisles).filter((s) => s.startsWith("aisle:"));
    expect(numbered).toEqual(["aisle:6", "aisle:5", "aisle:3", "aisle:2", "aisle:1"]);
  });

  it("places an aisle that only one item has near the item's category", () => {
    const order = stops([], { "item:pasta": "Back wall" });
    expect(order[order.indexOf("aisle:Back wall") - 1]).toBe(category("pasta-grains"));
  });

  it("drops aisles that nothing is in, and brings back their categories", () => {
    const order = stops(["aisle:4", category("produce")], { "category:snacks": "" });
    expect(order).not.toContain("aisle:4");
    expect([...order].sort()).toEqual([...plain].sort());
  });
});

describe("finding an item's aisle", () => {
  const aisles = { "category:pasta-grains": "7", "item:rice noodle": "4" } as const;
  it("prefers the item's own aisle over its category's", () => {
    expect(aisleFor(aisles, "Penne", "pasta-grains")).toBe("7");
    expect(aisleFor(aisles, "Rice noodles", "pasta-grains")).toBe("4");
    expect(stopFor(aisles, "Milk", "dairy-eggs")).toBe(category("dairy-eggs"));
  });
});

describe("what people type", () => {
  it("is stored in one form and shown in full", () => {
    expect(["7", " Aisle  7", "aisle 7B", "Back  wall", "aisle", " "].map(cleanAisle)).toEqual([
      "7",
      "7",
      "7B",
      "Back wall",
      "aisle",
      "",
    ]);
    expect(["7", "7B", "C", "Back wall"].map(aisleName)).toEqual([
      "Aisle 7",
      "Aisle 7B",
      "Aisle C",
      "Back wall",
    ]);
  });

  it("is checked", () => {
    expect(["aisle:7", "category:deli"].every(isStop)).toBe(true);
    expect(["aisle:", "aisle: 7", "category:x", "7", 7].some(isStop)).toBe(false);
    expect(["item:rice noodle", "category:deli"].every(isTarget)).toBe(true);
    expect(["item:Rice Noodles", "item:", "category:", "x"].some(isTarget)).toBe(false);
  });
});
