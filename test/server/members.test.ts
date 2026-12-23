import { describe, expect, it } from "vitest";
import { INACTIVE_AFTER, LIMITS, TAKEOVER_NOTICE } from "../../src/shared/limits";
import type { Credentials } from "../../src/shared/protocol";
import { call, createGroup, Device, id, inside, invite, itemOp, join, listOp } from "./helpers";

const remove = (by: Credentials, who: Credentials) =>
  call("DELETE", `/${by.groupId}/members/${who.memberId}`, { token: by.token });
const promote = (by: Credentials, who: Credentials) =>
  call("POST", `/${by.groupId}/owners/${who.memberId}`, { token: by.token });
const update = (by: Credentials, body: unknown) =>
  call("PATCH", `/${by.groupId}`, { token: by.token, body });
const roles = async (who: Credentials) => {
  const { group } = await (await Device.connect(who)).next("hello");
  return Object.fromEntries(group.members.map((m) => [m.name, m.role]));
};

describe("groups", () => {
  it("refuses unknown groups, wrong tokens and tokens from another group", async () => {
    const ana = await createGroup();
    const other = await createGroup();
    expect((await call("POST", `/${"0".repeat(64)}/invite`)).status).toBe(404);
    for (const token of ["", "x", `${ana.memberId}.wrong`, other.token]) {
      expect((await call("POST", `/${ana.groupId}/invite`, { token })).status).toBe(403);
      const device = await Device.connect({ ...ana, token: token || "x" });
      expect(await device.closeCode()).toBe(4403);
    }
  });

  it("needs usable names", async () => {
    for (const body of [{}, { name: " ", memberName: "Ana" }, { name: "x".repeat(61), memberName: "Ana" }]) {
      expect((await call("POST", "", { body })).status).toBe(400);
    }
  });
});

describe("invites", () => {
  it("shows the group's name before joining", async () => {
    const ana = await createGroup("Cabin trip");
    const { secret } = await invite(ana);
    const { body } = await call("POST", `/${ana.groupId}/preview`, { body: { invite: secret } });
    expect(body).toEqual({ name: "Cabin trip", members: 1 });
  });

  it("stops working when cancelled or expired", async () => {
    const ana = await createGroup();
    const { secret } = await invite(ana);
    const use = () =>
      call("POST", `/${ana.groupId}/join`, { body: { invite: secret, memberName: "Ben" } });
    await call("DELETE", `/${ana.groupId}/invite`, { token: ana.token });
    expect((await use()).status).toBe(410);

    const second = await invite(ana);
    expect(second.secret).not.toBe(secret);
    await inside(ana, (group) => {
      group.settings = { ...group.settings, invite: { ...second, expires: Date.now() - 1 } };
    });
    const late = { invite: second.secret, memberName: "Ben" };
    expect((await call("POST", `/${ana.groupId}/join`, { body: late })).status).toBe(410);
    const empty = { invite: "", memberName: "Ben" };
    expect((await call("POST", `/${ana.groupId}/join`, { body: empty })).status).toBe(410);
  });

  it("lets members invite only when an owner allows it", async () => {
    const ana = await createGroup();
    const ben = await join(ana);
    const ask = () => call("POST", `/${ben.groupId}/invite`, { token: ben.token });
    expect((await ask()).status).toBe(403);
    expect((await update(ben, { membersCanInvite: true })).status).toBe(403);
    await update(ana, { membersCanInvite: true });
    const { status, body } = await ask();
    expect(status).toBe(200);
    await update(ana, { membersCanInvite: false });
    const use = { invite: body.secret, memberName: "Cy" };
    expect((await call("POST", `/${ana.groupId}/join`, { body: use })).status).toBe(410);
  });
});

describe("removing people", () => {
  it("cuts off a removed member at once and cancels the invite link", async () => {
    const ana = await createGroup();
    const ben = await join(ana);
    const { secret } = await invite(ana);
    const device = await Device.connect(ben);
    await device.next("hello");
    expect((await remove(ana, ben)).status).toBe(200);
    expect(await device.closeCode()).toBe(4403);
    expect(await (await Device.connect(ben)).closeCode()).toBe(4403);
    const again = { invite: secret, memberName: "Ben" };
    expect((await call("POST", `/${ana.groupId}/join`, { body: again })).status).toBe(410);
  });

  it("keeps the items someone added after they are gone", async () => {
    const ana = await createGroup();
    const ben = await join(ana);
    const device = await Device.connect(ben);
    const list = id("list");
    await device.push(listOp(list), itemOp(id("item"), list));
    await remove(ben, ben);
    const { items, group } = await (await Device.connect(ana)).next("hello");
    expect(items).toMatchObject([{ text: "Milk", by: ben.memberId }]);
    expect(group.members.map((m) => m.name)).toEqual(["Ana"]);
  });

  it("doesn't let members remove others, or owners remove each other", async () => {
    const ana = await createGroup();
    const ben = await join(ana, "Ben");
    const cy = await join(ana, "Cy");
    expect((await remove(ben, cy)).status).toBe(403);
    expect((await promote(ben, ben)).status).toBe(403);
    expect((await promote(ana, ben)).status).toBe(200);
    expect((await remove(ana, ben)).status).toBe(403);
    expect((await remove(ben, ana)).status).toBe(403);
    expect(await roles(cy)).toEqual({ Ana: "owner", Ben: "owner", Cy: "member" });
  });

  it("hands over to the longest-standing active member when the last owner leaves", async () => {
    const ana = await createGroup();
    const ben = await join(ana, "Ben");
    const cy = await join(ana, "Cy");
    await inside(ana, (group, sql) => {
      sql.exec("UPDATE members SET joined = joined - 1000 WHERE id = ?", ben.memberId);
      const state = group.state;
      state.active[ben.memberId] = Date.now() - INACTIVE_AFTER - 1;
      group.state = state;
    });
    await remove(ana, ana);
    expect(await roles(cy)).toEqual({ Ben: "member", Cy: "owner" });
  });

  it("deletes everything when the last person leaves", async () => {
    const ana = await createGroup();
    await remove(ana, ana);
    expect(await (await Device.connect(ana)).closeCode()).toBe(4404);
  });

  it("doesn't count an automatic connection as activity", async () => {
    const ana = await createGroup();
    const active = () =>
      inside(ana, (group) => group.state.active[ana.memberId] as number);
    await inside(ana, (group) => {
      const state = group.state;
      state.active[ana.memberId] = 5;
      group.state = state;
    });
    await (await Device.connect(ana, -1, "&client=automatic")).next("hello");
    expect(await active()).toBe(5);
    await (await Device.connect(ana)).next("hello");
    expect(await active()).toBeGreaterThan(5);
  });
});

describe("a member's own data", () => {
  it("is given to that member only", async () => {
    const ana = await createGroup();
    const device = await Device.connect(ana);
    await device.push(listOp(id("list")));
    const get = (token: string) => call("GET", `/${ana.groupId}/me`, { token });
    const now = expect.closeTo(Date.now(), -5);
    expect((await get(ana.token)).body).toEqual({ joined: now, lastActive: now, changesToday: 1 });
    expect((await get(`${ana.memberId}.wrong`)).status).toBe(403);
  });
});

describe("the copy a removed person gets", () => {
  const copyOf = async (who: Credentials): Promise<Credentials | null> =>
    (await call("GET", `/${who.groupId}/copy`, { token: who.token })).body;

  async function removed() {
    const ana = await createGroup("Home");
    const ben = await join(ana);
    const device = await Device.connect(ana);
    const [list, old, milk, gone] = [id("list"), id("list"), id("item"), id("item")];
    await device.push(
      listOp(list),
      listOp(old, "Old"),
      itemOp(milk, list),
      itemOp(gone, list, "Gone"),
      itemOp(id("item"), old, "In a deleted list"),
      { k: "choice", id: "milk", at: Date.now(), category: "drinks" },
    );
    await device.push(
      { k: "item", id: gone, at: Date.now(), deleted: true },
      { k: "list", id: old, at: Date.now(), deleted: true },
    );
    await remove(ana, ben);
    return { ana, ben, device, list, milk, copy: (await copyOf(ben))! };
  }

  it("has the lists as they were, and only that person in it", async () => {
    const { ana, ben, copy, list, milk } = await removed();
    expect(copy).toEqual({ ...ben, groupId: expect.not.stringMatching(ana.groupId) });
    const hello = await (await Device.connect(copy)).next("hello");
    expect(hello.group).toEqual({
      name: "Home (copy)",
      membersCanInvite: false,
      copyOf: ana.groupId,
      members: [{ id: ben.memberId, name: "Ben", role: "owner" }],
    });
    expect(hello.lists.map((l) => l.id)).toEqual([list]);
    expect(hello.items.map((i) => i.id)).toEqual([milk]);
    expect(hello.choices).toEqual([{ id: "milk", category: "drinks" }]);
    expect(hello.seq).toBe(0);
  });

  it("is separate from the group from then on", async () => {
    const { device, copy, list } = await removed();
    const mine = await Device.connect(copy);
    await device.push(itemOp(id("item"), list, "Later in the group"));
    const { rejected } = await mine.push(itemOp(id("item"), list, "Later in the copy"));
    expect(rejected).toBeUndefined();
    const texts = async (who: Credentials) =>
      (await (await Device.connect(who)).next("hello")).items.map((i) => i.text).sort();
    expect(await texts(copy)).toEqual(["Later in the copy", "Milk"]);
  });

  it("is found by nobody else, and also after the group is gone", async () => {
    const { ana, ben, copy } = await removed();
    expect(await copyOf(ana)).toBeNull();
    expect(await copyOf({ ...ben, token: `${ben.memberId}.wrong` })).toBeNull();
    await remove(ana, ana);
    expect(await copyOf(ben)).toEqual(copy);
  });

  it("isn't made for someone who leaves, or when there are no lists", async () => {
    const ana = await createGroup();
    const [ben, cy] = [await join(ana, "Ben"), await join(ana, "Cy")];
    await remove(ana, ben);
    expect(await copyOf(ben)).toBeNull();
    await (await Device.connect(ana)).push(listOp(id("list")));
    await remove(cy, cy);
    expect(await copyOf(cy)).toBeNull();
  });

  it("has a daily limit, which never stops a removal", async () => {
    const ana = await createGroup();
    await (await Device.connect(ana)).push(listOp(id("list")));
    const people = [];
    for (let i = 0; i <= LIMITS.copiesPerGroupPerDay; i++) people.push(await join(ana, `P${i}`));
    for (const person of people) expect((await remove(ana, person)).status).toBe(200);
    expect(await copyOf(people.at(-2)!)).not.toBeNull();
    expect(await copyOf(people.at(-1)!)).toBeNull();
    expect(await roles(ana)).toEqual({ Ana: "owner" });
  });
});

describe("taking over from owners who are away", () => {
  const ask = (who: Credentials) => call("POST", `/${who.groupId}/takeover`, { token: who.token });
  const stop = (who: Credentials) => call("DELETE", `/${who.groupId}/takeover`, { token: who.token });
  const away = (...people: Credentials[]) =>
    inside(people[0]!, (group) => {
      const state = group.state;
      for (const { memberId } of people) state.active[memberId] = Date.now() - INACTIVE_AFTER - 1;
      group.state = state;
    });
  const timePasses = (who: Credentials) =>
    inside(who, (group) => {
      const { takeover, ...settings } = group.settings;
      group.settings = { ...settings, takeover: { ...takeover, at: Date.now() } };
    });
  const info = async (who: Credentials) => (await (await Device.connect(who)).next("hello")).group;

  it("makes the member an owner too when nobody declines in time", async () => {
    const ana = await createGroup();
    const ben = await join(ana, "Ben");
    await away(ana);
    expect((await info(ben)).ownersAway).toBe(true);
    expect((await ask(ben)).status).toBe(200);
    const { takeover } = await info(ben);
    expect(takeover!.by).toBe(ben.memberId);
    expect(takeover!.at).toBeGreaterThan(Date.now() + TAKEOVER_NOTICE - 60_000);
    expect(await roles(ben)).toEqual({ Ana: "owner", Ben: "member" });
    await timePasses(ben);
    const after = await info(ben);
    expect(after.members.map((m) => m.role)).toEqual(["owner", "owner"]);
    expect(after).not.toHaveProperty("takeover");
  });

  it("needs every owner to be away, and a member to ask", async () => {
    const ana = await createGroup();
    const [ben, cy] = [await join(ana, "Ben"), await join(ana, "Cy")];
    await promote(ana, ben);
    await away(ana);
    expect(await info(cy)).not.toHaveProperty("ownersAway");
    expect(await ask(cy)).toEqual({ status: 409, body: { error: "owner-active" } });
    await away(ana, ben);
    expect((await ask(ben)).status).toBe(403);
    expect((await ask({ ...cy, token: `${cy.memberId}.wrong` })).status).toBe(403);
    expect((await ask(cy)).status).toBe(200);
  });

  it("can be declined by an owner or withdrawn, but not stopped by other members", async () => {
    const ana = await createGroup();
    const [ben, cy] = [await join(ana, "Ben"), await join(ana, "Cy")];
    await away(ana);
    await ask(ben);
    await ask(cy);
    expect((await info(cy)).takeover!.by).toBe(ben.memberId);
    expect((await stop(cy)).status).toBe(403);
    expect((await stop(ben)).status).toBe(200);
    await ask(cy);
    expect((await info(ana)).takeover!.by).toBe(cy.memberId);
    expect((await stop(ana)).status).toBe(200);
    // Ana was here, so the 60 days start again.
    expect((await ask(cy)).status).toBe(409);
    expect(await roles(ana)).toEqual({ Ana: "owner", Ben: "member", Cy: "member" });
  });

  it("ends when the member leaves, is removed or is made an owner", async () => {
    const ana = await createGroup();
    for (const end of [(b: Credentials) => remove(b, b), (b: Credentials) => remove(ana, b), (b: Credentials) => promote(ana, b)]) {
      const ben = await join(ana, "Ben");
      await away(ana);
      await ask(ben);
      expect(await inside(ana, (group) => group.settings.takeover.by)).toBe(ben.memberId);
      await end(ben);
      expect(await inside(ana, (group) => group.settings.takeover)).toBeUndefined();
    }
  });

  it("moves along when the member's two memberships become one", async () => {
    const ana = await createGroup();
    const [phone, laptop] = [await join(ana, "Ben"), await join(ana, "Ben 2")];
    await away(ana);
    await ask(laptop);
    await inside(ana, (group) => group.claim(laptop.token, phone.token));
    expect((await info(phone)).takeover!.by).toBe(phone.memberId);
  });
});
