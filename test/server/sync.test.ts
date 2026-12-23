import { runDurableObjectAlarm } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { DELETED_LIFETIME, LIMITS } from "../../src/shared/limits";
import { nextMidnightUtc } from "../../src/server/pace";
import { createGroup, Device, id, inside, itemOp, join, listOp, stub } from "./helpers";

async function pair() {
  const ana = await createGroup();
  const ben = await join(ana);
  const [a, b] = [await Device.connect(ana), await Device.connect(ben)];
  await a.next("hello");
  await b.next("hello");
  const list = id("list");
  await a.push(listOp(list));
  await b.next("changes");
  return { ana, ben, a, b, list };
}

describe("syncing", () => {
  it("sends a change to everyone in the group", async () => {
    const { a, b, ana, list } = await pair();
    const milk = id("item");
    await a.push(itemOp(milk, list));
    const { items } = await b.next("changes");
    expect(items).toEqual([
      {
        id: milk,
        listId: list,
        text: "Milk",
        quantity: null,
        unit: "",
        note: "",
        category: "other",
        categorySource: "auto",
        done: false,
        pos: 1,
        deleted: false,
        by: ana.memberId,
      },
    ]);
  });

  it("sends only what is new when a device comes back", async () => {
    const { a, ben, list } = await pair();
    const [milk, eggs] = [id("item"), id("item")];
    await a.push(itemOp(milk, list));
    const { seq } = await (await Device.connect(ben)).next("hello");
    await a.push(itemOp(eggs, list, "Eggs"));

    const hello = await (await Device.connect(ben, seq)).next("hello");
    expect(hello.full).toBe(false);
    expect(hello.lists).toEqual([]);
    expect(hello.items.map((i) => i.id)).toEqual([eggs]);

    const again = await (await Device.connect(ben, hello.seq)).next("hello");
    expect([again.full, again.items]).toEqual([false, []]);
  });

  it("keeps changes to different fields of one item", async () => {
    const { a, b, ana, list } = await pair();
    const milk = id("item");
    await a.push({ ...itemOp(milk, list), at: Date.now() - 10_000 });
    const at = Date.now();
    // Ben renamed it first but was offline, so his change arrives last.
    await a.push({ k: "item", id: milk, at, done: true });
    await b.push({ k: "item", id: milk, at: at - 1, text: "Oat milk" });
    const { items } = await (await Device.connect(ana)).next("hello");
    expect(items[0]).toMatchObject({ text: "Oat milk", done: true });
  });

  it("lets the latest change win, even when an older one arrives later", async () => {
    const { a, b, ana, list } = await pair();
    const milk = id("item");
    const start = Date.now() - 60_000;
    await a.push({ k: "item", id: milk, at: start, listId: list, text: "Milk" });
    await a.push({ k: "item", id: milk, at: start + 20_000, text: "Two milks" });
    await b.push({ k: "item", id: milk, at: start + 10_000, text: "Oat milk" });
    const { items } = await (await Device.connect(ana)).next("hello");
    expect(items[0]!.text).toBe("Two milks");
  });

  it("corrects for a device whose clock is wrong", async () => {
    const { a, b, ana, list } = await pair();
    const milk = id("item");
    const hour = 3_600_000;
    a.send([{ ...itemOp(milk, list), at: Date.now() + hour }], hour);
    await a.next("ack");
    await b.push({ k: "item", id: milk, at: Date.now() + 5, text: "Oat milk" });
    const { items } = await (await Device.connect(ana)).next("hello");
    expect(items[0]!.text).toBe("Oat milk");
  });

  it("applies a repeated change once", async () => {
    const { a, ana, list } = await pair();
    const op = itemOp(id("item"), list);
    await a.push(op);
    const before = await (await Device.connect(ana)).next("hello");
    await a.push(op);
    const after = await (await Device.connect(ana)).next("hello");
    expect(after.seq).toBe(before.seq);
    expect(after.items).toHaveLength(1);
  });

  it("never replaces a person's category with a guess", async () => {
    const { a, b, ana, list } = await pair();
    const milk = id("item");
    await a.push(itemOp(milk, list));
    const pick = { category: "drinks", categorySource: "person" } as const;
    await a.push(
      { k: "item", id: milk, at: Date.now(), ...pick },
      { k: "choice", id: "milk", at: Date.now(), category: "drinks" },
    );
    const guess = { category: "dairy-eggs", categorySource: "auto" } as const;
    await b.push({ k: "item", id: milk, at: Date.now() + 1, text: "Whole milk", ...guess });
    const { items, choices } = await (await Device.connect(ana)).next("hello");
    expect(items[0]).toMatchObject({ text: "Whole milk", ...pick });
    expect(choices).toEqual([{ id: "milk", category: "drinks" }]);
  });

  it("restores a deleted list with its items", async () => {
    const { a, ana, list } = await pair();
    await a.push(itemOp(id("item"), list));
    await a.push({ k: "list", id: list, at: Date.now(), deleted: true });
    expect((await (await Device.connect(ana)).next("hello")).lists).toEqual([]);
    await a.push({ k: "list", id: list, at: Date.now(), deleted: false });
    const hello = await (await Device.connect(ana)).next("hello");
    expect(hello.lists).toHaveLength(1);
    expect(hello.items).toHaveLength(1);
  });

  it("writes two rows for one change", async () => {
    const { a, ana, list } = await pair();
    const rows = () =>
      inside(ana, async (group) => {
        const written: number[] = [];
        const exec = group.sql.exec.bind(group.sql);
        const op = itemOp(id("item"), list);
        group.sql.exec = (...args: unknown[]) => {
          const cursor = exec(...args);
          written.push(cursor.rowsWritten);
          return cursor;
        };
        const ws = group.ctx.getWebSockets(ana.memberId)[0];
        const message = { t: "push", id: 99, now: Date.now(), ops: [op] };
        await group.webSocketMessage(ws, JSON.stringify(message));
        delete group.sql.exec;
        return written.reduce((sum, n) => sum + n, 0);
      });
    void a;
    expect(await rows()).toBe(2);
  });
});

describe("clearing out deleted items", () => {
  it("removes them for good and makes devices that missed it start over", async () => {
    const { a, ana, list } = await pair();
    const [milk, eggs] = [id("item"), id("item")];
    await a.push(itemOp(milk, list), itemOp(eggs, list, "Eggs"));
    const { seq } = await (await Device.connect(ana)).next("hello");
    await a.push({ k: "item", id: milk, at: Date.now(), deleted: true });

    await inside(ana, (_, sql) => {
      sql.exec(
        "UPDATE items SET stamps = json_set(stamps, '$.deleted', ?) WHERE id = ?",
        Date.now() - DELETED_LIFETIME - 1,
        milk,
      );
    });
    expect(await runDurableObjectAlarm(stub(ana))).toBe(true);

    await inside(ana, (_, sql) => {
      const kept = sql.exec<{ id: string }>("SELECT id FROM items").toArray();
      expect(kept.map((r) => r.id)).toEqual([eggs]);
    });
    const hello = await (await Device.connect(ana, seq)).next("hello");
    expect(hello.full).toBe(true);
    expect(hello.items.map((i) => i.id)).toEqual([eggs]);
  });
});

describe("limits", () => {
  it("refuses anything that isn't a valid list or item, and keeps the rest", async () => {
    const { a, ana, list } = await pair();
    const good = itemOp(id("item"), list);
    a.send([
      { ...good, id: id("item"), data: "anything" },
      { ...good, id: id("item"), text: "x".repeat(LIMITS.itemText + 1) },
      { ...good, id: id("item"), note: "x".repeat(LIMITS.itemNote + 1) },
      { ...good, id: id("item"), text: "   " },
      { ...good, id: id("item"), done: "yes" },
      { ...good, id: id("item"), listId: id("list") },
      { ...good, id: id("item"), quantity: 0 },
      { ...good, id: id("item"), category: "anything", categorySource: "auto" },
      { ...good, id: id("item"), category: "produce" },
      { k: "choice", id: "Not A Key", at: Date.now(), category: "produce" },
      { k: "file", id: id("file"), at: Date.now() },
      null,
      good,
    ]);
    const ack = await a.next("ack");
    expect(ack.rejected).toEqual(
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((index) => ({ index, reason: "invalid" })),
    );
    expect((await (await Device.connect(ana)).next("hello")).items).toHaveLength(1);
  });

  it("refuses new items when the group is full, but still accepts edits", async () => {
    const { a, ana, list } = await pair();
    const milk = id("item");
    await a.push(itemOp(milk, list));
    await inside(ana, (group) => {
      group.state = { ...group.state, rows: LIMITS.rowsPerGroup };
    });
    const ack = await a.push(itemOp(id("item"), list), {
      k: "item",
      id: milk,
      at: Date.now(),
      done: true,
    });
    expect(ack.rejected).toEqual([{ index: 0, reason: "full" }]);
    const { items } = await (await Device.connect(ana)).next("hello");
    expect(items).toMatchObject([{ id: milk, done: true }]);
  });

  it("asks a device to hold its changes after too many in a day", async () => {
    const { a, b, ana, list } = await pair();
    await inside(ana, (group) => {
      const state = group.state;
      state.changes[ana.memberId] = LIMITS.changesPerMemberPerDay;
      group.state = state;
    });
    a.send([itemOp(id("item"), list)]);
    const { pace } = await a.next("pace");
    expect(pace).toMatchObject({ mode: "hold", until: nextMidnightUtc(Date.now()) });
    // The limit is per person.
    expect(await b.push(itemOp(id("item"), list))).not.toHaveProperty("rejected");
  });

  it("disconnects a device that sends too much or sends nonsense", async () => {
    const { a, b } = await pair();
    for (let i = 0; i <= LIMITS.messagesPerTenSeconds; i++) a.send([null]);
    expect(await a.closeCode()).toBe(4429);
    b.sendRaw("not json");
    expect(await b.closeCode()).toBe(1008);
  });
});
