import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Env } from "../../src/server/env";
import { recordError } from "../../src/server/metrics";
import { call, createGroup, Device, id, inside, itemOp, listOp, worker } from "./helpers";

const { METRICS } = env as unknown as Env;
let points: string[] = [];

/** One line per point: its texts, then its numbers without the time a request took. */
beforeEach(() => {
  points = [];
  vi.spyOn(Object.getPrototypeOf(METRICS), "writeDataPoint").mockImplementation((point: any) => {
    const numbers = point.indexes[0] === "request" ? point.doubles.slice(0, 1) : point.doubles;
    points.push([...point.indexes, ...point.blobs, ...numbers].join(" | "));
  });
});
afterEach(() => vi.restoreAllMocks());

it("records requests by route, without the ids in the address", async () => {
  const ana = await createGroup();
  await call("POST", `/${ana.groupId}/invite`, { token: ana.token });
  await call("POST", `/${ana.groupId}/invite`, { token: "wrong" });
  await call("DELETE", `/${ana.groupId}/members/someone`, { token: ana.token });
  await call("GET", "/milk/eggs");
  expect(points).toEqual([
    "request | POST /api/groups | ok | 201",
    "request | POST /api/groups/:id/invite | ok | 200",
    "request | POST /api/groups/:id/invite | forbidden | 403",
    "request | DELETE /api/groups/:id/members/:id | not-found | 404",
    "request | other | not-found | 404",
  ]);
});

it("records how a sign-in ended", async () => {
  await worker.fetch("https://lists.test/api/auth/google/callback", { redirect: "manual" });
  expect(points).toEqual(["request | GET /api/auth/google/callback | failed | 302"]);
});

it("records changes and the first visit of a day, but nothing about them", async () => {
  const ana = await createGroup("Our home", "Ana");
  await inside(ana, (group) => (group.state = { ...group.state, active: {} }));
  points = [];
  const device = await Device.connect(ana);
  await Device.connect(ana);
  const list = id("list");
  await device.push(listOp(list), itemOp(id("item"), list, "Secret present"));
  await device.push(itemOp(id("item"), "no-such-list"));
  expect(points).toEqual([
    "visit",
    "request | GET /api/groups/:id/sync | ok | 101",
    "request | GET /api/groups/:id/sync | ok | 101",
    "push | ok | 2",
    "push | invalid | 1",
  ]);
});

it("records devices that are turned away", async () => {
  const ana = await createGroup();
  points = [];
  await (await Device.connect({ ...ana, token: "wrong" })).closeCode();
  const device = await Device.connect(ana);
  device.sendRaw("nonsense");
  await device.closeCode();
  expect(points.filter((p) => p.startsWith("refused"))).toEqual([
    "refused | not-member",
    "refused | bad-message",
  ]);
});

it("records a failure while saving, and leaves out text that couldn't be read", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const ana = await createGroup();
  await Device.connect(ana);
  points = [];
  await inside(ana, async (group) => {
    group.applyOp = () => {
      throw new TypeError("no such column");
    };
    const [ws] = group.ctx.getWebSockets(ana.memberId);
    const message = { t: "push", id: 1, now: Date.now(), ops: [listOp(id("list"))] };
    await expect(group.webSocketMessage(ws, JSON.stringify(message))).rejects.toThrow();
  });
  let unreadable: unknown;
  try {
    JSON.parse("Secret present");
  } catch (error) {
    unreadable = error;
  }
  recordError(env as unknown as Env, "Test", unreadable);
  expect(points).toEqual([
    "error | Saving changes | TypeError | no such column",
    "error | Test | SyntaxError | ",
  ]);
});

it("keeps working when metrics can't be recorded", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(Object.getPrototypeOf(METRICS), "writeDataPoint").mockImplementation(() => {
    throw new Error("limit reached");
  });
  expect((await createGroup()).groupId).toBeTruthy();
});

it("accepts crash reports from the app, and nothing else in them", async () => {
  const report = async (body: object, site = "same-origin") =>
    (
      await worker.fetch("https://lists.test/api/problem", {
        method: "POST",
        headers: { "Sec-Fetch-Site": site },
        body: JSON.stringify(body),
      })
    ).status;
  const crash = { name: "TypeError", place: "index-D-Ab12.js:1:2345" };
  expect(await report(crash)).toBe(200);
  expect(await report({ ...crash, message: "Secret present" })).toBe(200);
  expect(await report(crash, "cross-site")).toBe(403);
  expect(await report({ ...crash, name: "Secret present" })).toBe(400);
  expect(await report({ ...crash, place: "https://example.com/a.js:1:2" })).toBe(400);
  expect(await report({})).toBe(400);
  expect(points.filter((p) => p.startsWith("problem"))).toEqual([
    "problem | TypeError | index-D-Ab12.js:1:2345",
    "problem | TypeError | index-D-Ab12.js:1:2345",
  ]);
});
