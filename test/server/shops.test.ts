import { env } from "cloudflare:workers";
import { runDurableObjectAlarm } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Env } from "../../src/server/env";
import { Group } from "../../src/server/group";
import { DELETED_LIFETIME, LIMITS } from "../../src/shared/limits";
import type { Credentials } from "../../src/shared/protocol";
import {
  call,
  createGroup,
  Device,
  id,
  inside,
  itemOp,
  join,
  listOp,
  placeOp,
  shopOp,
  stub,
} from "./helpers";

async function setUp() {
  const ana = await createGroup();
  const a = await Device.connect(ana);
  await a.next("hello");
  const [list, shop] = [id("list"), id("shop")];
  await a.push(listOp(list), shopOp(shop));
  return { ana, a, list, shop };
}
const hello = async (who: Credentials, since = -1) =>
  (await Device.connect(who, since)).next("hello");

describe("shops", () => {
  it("syncs a shop, its aisles and the list that uses it", async () => {
    const { ana, a, list, shop } = await setUp();
    const ben = await join(ana);
    const b = await Device.connect(ben);
    const { seq } = await b.next("hello");
    const order = ["aisle:7", "category:deli"] as const;
    const ack = await a.push(
      { k: "list", id: list, at: Date.now(), shopId: shop },
      { k: "shop", id: shop, at: Date.now(), order: [...order] },
      placeOp(shop, "category:snacks", "7"),
      placeOp(shop, "item:battery", "Tills"),
    );
    expect(ack).not.toHaveProperty("rejected");
    const places = [
      { id: `${shop}/category:snacks`, aisle: "7" },
      { id: `${shop}/item:battery`, aisle: "Tills" },
    ];
    const expected = {
      lists: [expect.objectContaining({ id: list, shopId: shop })],
      shops: [{ id: shop, name: "Corner Market", order, deleted: false }],
      places,
    };
    expect(await b.next("changes")).toMatchObject(expected);
    expect(await hello(ben)).toMatchObject({ full: true, ...expected });
    expect(await hello(ben, seq)).toMatchObject({ full: false, ...expected });
  });

  it("keeps aisles that two people set at the same time, and tells devices about cleared ones", async () => {
    const { ana, a, shop } = await setUp();
    const b = await Device.connect(await join(ana));
    await a.push(placeOp(shop, "category:snacks", "7"));
    await b.push(placeOp(shop, "category:drinks", "8"));
    const { places, seq } = await hello(ana);
    expect(places.map((p) => p.aisle).sort()).toEqual(["7", "8"]);
    await a.push(placeOp(shop, "category:snacks", ""));
    expect((await hello(ana, seq)).places).toEqual([{ id: `${shop}/category:snacks`, aisle: "" }]);
    expect((await hello(ana)).places).toHaveLength(1);
  });

  it("refuses anything that isn't a valid shop or aisle", async () => {
    const { a, shop } = await setUp();
    const at = Date.now();
    const place = placeOp(shop, "category:snacks", "7");
    a.send([
      { ...place, aisle: " 7" },
      { ...place, aisle: "x".repeat(LIMITS.aisle + 1) },
      { ...place, id: `${shop}/anything` },
      { ...place, id: `${id("shop")}/category:snacks` },
      { k: "place", id: place.id, at },
      { k: "shop", id: shop, at, order: ["anything"] },
      { k: "shop", id: shop, at, order: Array(LIMITS.stopsPerShop + 1).fill("aisle:1") },
      { k: "shop", id: id("shop"), at },
      place,
    ]);
    const { rejected } = await a.next("ack");
    // The last bad one names no shop to create, so it changes nothing.
    expect(rejected?.map((r) => r.index)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("restores a deleted shop with its aisles, and clears them out for good later", async () => {
    const { ana, a, shop } = await setUp();
    const other = id("shop");
    await a.push(placeOp(shop, "category:snacks", "7"), shopOp(other));
    await a.push(placeOp(other, "category:snacks", "3"));
    await a.push({ k: "shop", id: shop, at: Date.now(), deleted: true });
    expect((await hello(ana)).shops.map((s) => s.id)).toEqual([other]);
    await a.push({ k: "shop", id: shop, at: Date.now(), deleted: false });
    expect((await hello(ana)).shops).toHaveLength(2);
    await a.push({ k: "shop", id: shop, at: Date.now(), deleted: true });
    await inside(ana, (_, sql) => {
      sql.exec(
        "UPDATE shops SET stamps = json_set(stamps, '$.deleted', ?) WHERE id = ?",
        Date.now() - DELETED_LIFETIME - 1,
        shop,
      );
    });
    expect(await runDurableObjectAlarm(stub(ana))).toBe(true);
    await inside(ana, (group, sql) => {
      expect(sql.exec("SELECT id FROM places").toArray()).toEqual([
        { id: `${other}/category:snacks` },
      ]);
      expect(group.state.rows).toBe(3);
    });
  });

  it("are in the copy that a removed person gets", async () => {
    const { ana, a, list, shop } = await setUp();
    const ben = await join(ana);
    await a.push(
      { k: "list", id: list, at: Date.now(), shopId: shop },
      placeOp(shop, "category:snacks", "7"),
    );
    await call("DELETE", `/${ana.groupId}/members/${ben.memberId}`, { token: ana.token });
    const { body: copy } = await call("GET", `/${ben.groupId}/copy`, { token: ben.token });
    expect(await hello(copy)).toMatchObject({
      lists: [{ id: list, shopId: shop }],
      shops: [{ id: shop }],
      places: [{ aisle: "7" }],
    });
  });

  it("work in a group made before there were shops", async () => {
    const { ana, a, list, shop } = await setUp();
    await a.push(itemOp(id("item"), list));
    await inside(ana, (group, sql) => {
      // Back to how such a group was stored.
      sql.exec("DROP TABLE shops; DROP TABLE places; ALTER TABLE lists DROP COLUMN shop_id");
      new Group(group.ctx, env as unknown as Env);
    });
    const before = await hello(ana);
    expect(before).toMatchObject({ lists: [{ id: list, shopId: null }], items: [{ text: "Milk" }] });
    const ack = await a.push(shopOp(shop), placeOp(shop, "category:snacks", "7"), {
      k: "list",
      id: list,
      at: Date.now(),
      shopId: shop,
    });
    expect(ack).not.toHaveProperty("rejected");
    expect(await hello(ana)).toMatchObject({
      lists: [{ shopId: shop }],
      places: [{ aisle: "7" }],
    });
  });
});
