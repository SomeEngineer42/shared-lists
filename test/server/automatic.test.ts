import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Env } from "../../src/server/env";
import { Group } from "../../src/server/group";
import { INACTIVE_AFTER } from "../../src/shared/limits";
import type { Credentials, Item, ItemOp } from "../../src/shared/protocol";
import { call, createGroup, Device, id, inside, invite, itemOp, join, listOp } from "./helpers";

async function connect(owner: Credentials): Promise<Credentials> {
  const { secret } = await invite(owner);
  const body = { invite: secret, memberName: "Home Assistant", automatic: true };
  return (await call("POST", `/${owner.groupId}/join`, { body })).body;
}

const as = (who: Credentials, method: string, path: string) =>
  call(method, `/${who.groupId}${path}`, { token: who.token });
const members = async (who: Credentials) =>
  (await (await Device.connect(who)).next("hello")).group.members;

describe("Home Assistant in a group", () => {
  it("can use the lists and nothing else", async () => {
    const ana = await createGroup();
    const home = await connect(ana);
    expect(await members(ana)).toMatchObject([
      { name: "Ana", role: "owner" },
      { name: "Home Assistant", role: "member", automatic: true },
    ]);
    expect((await members(ana))[0]).not.toHaveProperty("automatic");

    const device = await Device.connect(home);
    expect(await device.push(listOp(id("list")))).not.toHaveProperty("rejected");

    await call("PATCH", `/${ana.groupId}`, { token: ana.token, body: { membersCanInvite: true } });
    expect((await as(home, "POST", "/invite")).status).toBe(403);
    expect((await as(home, "DELETE", `/members/${ana.memberId}`)).status).toBe(403);
    expect((await as(ana, "POST", `/owners/${home.memberId}`)).status).toBe(400);
  });

  it("never counts as active, even when it changes something", async () => {
    const ana = await createGroup();
    const home = await connect(ana);
    const device = await Device.connect(home);
    await device.push(listOp(id("list")));
    const active = await inside(ana, (group) => group.state.active);
    expect(Object.keys(active)).toEqual([ana.memberId]);
  });

  it("can't take over, by asking or when the last owner leaves", async () => {
    const ana = await createGroup();
    const home = await connect(ana);
    const ben = await join(ana, "Ben");
    await inside(ana, (group, sql) => {
      sql.exec("UPDATE members SET joined = 1 WHERE id = ?", home.memberId);
      const state = group.state;
      for (const who of [ana, ben]) state.active[who.memberId] = Date.now() - INACTIVE_AFTER - 1;
      group.state = state;
    });
    expect((await as(home, "POST", "/takeover")).status).toBe(403);
    await as(ana, "DELETE", `/members/${ana.memberId}`);
    expect(await members(ben)).toMatchObject([{ name: "Home Assistant" }, { role: "owner" }]);
  });

  it("doesn't keep a group alive that everyone left", async () => {
    const ana = await createGroup();
    const home = await connect(ana);
    const device = await Device.connect(home);
    const phone = await Device.connect(ana);
    await as(ana, "DELETE", `/members/${ana.memberId}`);
    expect(await device.closeCode()).toBe(4404);
    // The person's own devices have to delete their copies.
    expect(await phone.closeCode()).toBe(4403);
    expect(await (await Device.connect(home)).closeCode()).toBe(4404);
  });

  it("gets no copy when it is disconnected, and can leave by itself", async () => {
    const ana = await createGroup();
    await (await Device.connect(ana)).push(listOp(id("list")));
    const home = await connect(ana);
    const device = await Device.connect(home);
    await as(ana, "DELETE", `/members/${home.memberId}`);
    expect(await device.closeCode()).toBe(4403);
    expect((await as(home, "GET", "/copy")).body).toBeNull();

    const again = await connect(ana);
    expect((await as(again, "DELETE", `/members/${again.memberId}`)).status).toBe(200);
    expect(await members(ana)).toHaveLength(1);
  });

  it("can't be claimed for someone's account", async () => {
    const ana = await createGroup();
    const home = await connect(ana);
    const claim = (stored: string | null) =>
      inside(ana, (group) => group.claim(home.token, stored));
    expect(await claim(null)).toBeNull();
    expect(await claim(ana.token)).toBe("stored");
    expect(await members(ana)).toHaveLength(2);
  });

  it("can join a group made before this existed", async () => {
    const ana = await createGroup();
    await inside(ana, (group, sql) => {
      sql.exec("ALTER TABLE members DROP COLUMN automatic");
      new Group(group.ctx, env as unknown as Env);
    });
    await connect(ana);
    expect(await members(ana)).toMatchObject([{ name: "Ana" }, { automatic: true }]);
  });
});

describe("an item sent as it was typed", () => {
  async function setUp(shopping = true) {
    const ana = await createGroup();
    const device = await Device.connect(ana);
    const list = id("list");
    const item = id("item");
    await device.push({ k: "list", id: list, at: Date.now(), name: "List", shopping });
    const send = async (op: Partial<ItemOp>): Promise<Item> => {
      const ack = await device.push({ k: "item", id: item, at: Date.now(), ...op });
      expect(ack).not.toHaveProperty("rejected");
      const { items } = await (await Device.connect(ana)).next("hello");
      return items.find((i) => i.id === item)!;
    };
    return { device, list, send };
  }

  it("gets its amount and category from the server", async () => {
    const { list, send } = await setUp();
    expect(await send({ listId: list, typed: "2 lb pasta" })).toMatchObject({
      text: "Pasta",
      quantity: 2,
      unit: "lb",
      category: "pasta-grains",
      categorySource: "auto",
    });
    expect(await send({ typed: "Oat milk" })).toMatchObject({
      text: "Oat milk",
      quantity: null,
      unit: "",
      category: "dairy-eggs",
    });
  });

  it("gets the category the group remembers, and keeps one a person picked", async () => {
    const { device, list, send } = await setUp();
    await device.push({ k: "choice", id: "oat milk", at: Date.now(), category: "drinks" });
    expect(await send({ listId: list, typed: "Oat milk" })).toMatchObject({ category: "drinks" });
    await send({ category: "baby", categorySource: "person" });
    expect(await send({ typed: "Pasta" })).toMatchObject({ text: "Pasta", category: "baby" });
  });

  it("keeps a unit that only a person could know", async () => {
    const { list, send } = await setUp();
    await send({ listId: list, text: "Brie", quantity: 2, unit: "wheels" });
    expect(await send({ typed: "3 wheels brie" })).toMatchObject({
      text: "Brie",
      quantity: 3,
      unit: "wheels",
    });
    expect(await send({ typed: "wheels Brie" })).toMatchObject({ quantity: null, unit: "wheels" });
    expect(await send({ typed: "Brie" })).toMatchObject({ quantity: null, unit: "" });
  });

  it("is left alone on a list that isn't for shopping", async () => {
    const { list, send } = await setUp(false);
    expect(await send({ listId: list, typed: "2 calls to make" })).toMatchObject({
      text: "2 calls to make",
      quantity: null,
    });
  });

  it("brings back an item of that name that is checked off", async () => {
    const { device, list, send } = await setUp();
    await send({ listId: list, text: "Thyme", quantity: 2, unit: "jars", note: "Dried", done: true });
    const add = (typed: string, more: Partial<ItemOp> = {}) =>
      device.push({ k: "item", id: id("item"), at: Date.now(), listId: list, typed, pos: 9, ...more });
    const back = { text: "Thyme", quantity: 3, unit: "", note: "Dried", done: false, pos: 9 };

    await add("3 thyme", { note: "", done: false });
    expect(await send({})).toMatchObject(back);
    // It isn't checked off any more, so this one is new.
    await add("Thyme");
    const { items } = await (await Device.connect(device.who)).next("hello");
    expect(items).toHaveLength(2);
    expect(items).toContainEqual(expect.objectContaining(back));
  });

  it("tells everyone about the item that came back", async () => {
    const { device, list, send } = await setUp(false);
    const old = await send({ listId: list, text: "Call Mom", done: true });
    const other = await Device.connect(device.who, 999);
    await other.next("hello");
    const typed = { k: "item", id: id("item"), at: Date.now(), listId: list, typed: "call mom" };
    await device.push(typed as ItemOp);
    const { items } = await other.next("changes");
    expect(items).toEqual([{ ...old, done: false }]);
  });

  it("can't also say what the text is", async () => {
    const { device, list } = await setUp();
    const both = { ...itemOp(id("item"), list), typed: "Milk" } as ItemOp;
    expect((await device.push(both)).rejected).toEqual([{ index: 0, reason: "invalid" }]);
  });
});
