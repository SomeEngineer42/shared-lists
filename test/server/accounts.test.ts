import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../../src/server/env";
import { LIMITS, SESSION_LIFETIME, SESSION_REFRESH } from "../../src/shared/limits";
import type { AccountAnswer, Credentials } from "../../src/shared/protocol";
import { call, createGroup, Device, inside, join, worker } from "./helpers";

const SITE = "https://lists.test";
const { ACCOUNTS } = env as unknown as Env;
const cookies = (response: Response) =>
  response.headers.getSetCookie().map((c) => c.split(";")[0]!).join("; ");

/** Goes to Google and back. `claims` changes what Google says, and `state` what comes back. */
async function google(
  sub: string,
  options: { claims?: object; state?: string; query?: string; status?: number } = {},
): Promise<{ location: string; cookie: string; sent: URLSearchParams | null }> {
  const start = await worker.fetch(`${SITE}/api/auth/google`, { redirect: "manual" });
  const asked = new URL(start.headers.get("Location")!).searchParams;
  let sent: URLSearchParams | null = null;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    sent = init!.body as URLSearchParams;
    const claims = {
      iss: "https://accounts.google.com",
      aud: "test-client",
      exp: Date.now() / 1000 + 60,
      nonce: asked.get("nonce"),
      sub,
      given_name: "Zoë",
      email: "zoe@example.com",
      ...options.claims,
    };
    const bytes = new TextEncoder().encode(JSON.stringify(claims));
    const part = btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_");
    return Response.json({ id_token: `x.${part}.x` }, { status: options.status ?? 200 });
  });
  const query = options.query ?? `code=abc&state=${options.state ?? asked.get("state")}`;
  const end = await worker.fetch(`${SITE}/api/auth/google/callback?${query.replace("STATE", asked.get("state")!)}`, {
    redirect: "manual",
    headers: { Cookie: cookies(start) },
  });
  return { location: end.headers.get("Location")!, cookie: cookies(end), sent };
}

async function sync(
  cookie: string,
  body: { add?: unknown[]; left?: unknown[] } = {},
  headers: Record<string, string> = {},
) {
  const response = await worker.fetch(`${SITE}/api/account`, {
    method: "POST",
    headers: { Cookie: cookie, ...headers },
    body: JSON.stringify(body),
  });
  return {
    status: response.status,
    setCookie: response.headers.get("Set-Cookie"),
    ...((await response.json()) as AccountAnswer),
  };
}

const members = async (who: Credentials) =>
  (await (await Device.connect(who)).next("hello")).group.members;
const inAccount = (sub: string, action: (sql: SqlStorage) => void) =>
  runInDurableObject(ACCOUNTS.get(ACCOUNTS.idFromName(`google:${sub}`)), (_, state) =>
    action(state.storage.sql),
  );

afterEach(() => vi.restoreAllMocks());

describe("signing in with Google", () => {
  it("creates an account once and finds it again", async () => {
    const first = await google("one");
    expect(first.location).toBe("/?signin=new");
    expect((await google("one")).location).toBe("/?signin=ok");
    const { account } = await sync(first.cookie);
    expect(account).toEqual({ name: "Zoë", email: "zoe@example.com", groups: [] });
  });

  it("proves to Google that the same browser and service are asking", async () => {
    const start = await worker.fetch(`${SITE}/api/auth/google`, { redirect: "manual" });
    const url = new URL(start.headers.get("Location")!);
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("redirect_uri")).toBe(`${SITE}/api/auth/google/callback`);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    const { sent } = await google("two");
    expect(sent!.get("client_secret")).toBe("test-secret");
    expect(sent!.get("code_verifier")).toMatch(/^[\w-]{43}$/);
  });

  it("refuses answers that aren't for this sign-in", async () => {
    for (const options of [
      { state: "wrong" },
      { query: "state=STATE" },
      { claims: { aud: "another-app" } },
      { claims: { iss: "https://example.com" } },
      { claims: { nonce: "wrong" } },
      { claims: { exp: Date.now() / 1000 - 1 } },
      { claims: { sub: "" } },
      { status: 401 },
    ]) {
      const { location, cookie } = await google("refused", options);
      expect(location).toBe("/?signin=failed");
      expect(cookie).toBe("__Host-signin=");
    }
    expect((await google("refused")).location).toBe("/?signin=new");
  });

  it("comes back quietly when the person changes their mind", async () => {
    const { location } = await google("x", { query: "error=access_denied&state=STATE" });
    expect(location).toBe("/?signin=cancelled");
  });
});

describe("sessions", () => {
  it("ends at sign-out, on that browser only", async () => {
    const [a, b] = [await google("three"), await google("three")];
    await worker.fetch(`${SITE}/api/auth/sign-out`, {
      method: "POST",
      headers: { Cookie: a.cookie },
    });
    expect((await sync(a.cookie)).account).toBeNull();
    expect((await sync(b.cookie)).account).not.toBeNull();
  });

  it("refuses wrong, missing and expired sessions", async () => {
    const { cookie } = await google("four");
    expect((await sync("")).account).toBeNull();
    expect((await sync(`${cookie}x`)).account).toBeNull();
    expect((await sync("__Host-session=nonsense.x")).account).toBeNull();
    await inAccount("four", (sql) =>
      sql.exec("UPDATE sessions SET seen = ?", Date.now() - SESSION_LIFETIME),
    );
    const late = await sync(cookie);
    expect(late.account).toBeNull();
    expect(late.setCookie).toContain("Max-Age=0");
  });

  it("renews a session that is used, but not every time", async () => {
    const { cookie } = await google("five");
    expect((await sync(cookie)).setCookie).toBeNull();
    await inAccount("five", (sql) =>
      sql.exec("UPDATE sessions SET seen = ?", Date.now() - SESSION_REFRESH),
    );
    expect((await sync(cookie)).setCookie).toContain("__Host-session=");
    expect((await sync(cookie)).setCookie).toBeNull();
  });

  it("refuses requests from other sites", async () => {
    const { cookie } = await google("six");
    const { status } = await sync(cookie, {}, { "Sec-Fetch-Site": "cross-site" });
    expect(status).toBe(403);
  });
});

describe("groups in an account", () => {
  it("brings a device's groups to the other devices", async () => {
    const ana = await createGroup();
    const { cookie } = await google("seven");
    await sync(cookie, { add: [ana] });
    const other = await google("seven");
    expect((await sync(other.cookie)).account!.groups).toEqual([ana]);
  });

  it("stores only real memberships", async () => {
    const ana = await createGroup();
    const { cookie } = await google("eight");
    const add = [
      { ...ana, token: `${ana.memberId}.wrong` },
      { groupId: "notes", memberId: "my", token: "data" },
      { groupId: "0".repeat(64), memberId: "my", token: "my.data" },
      "text",
      null,
    ];
    expect((await sync(cookie, { add })).account!.groups).toEqual([]);
  });

  it("makes one person of two memberships, keeping ownership and the longer standing", async () => {
    const ana = await createGroup();
    const ben = await join(ana);
    await inside(ana, (_, sql) => {
      sql.exec("UPDATE members SET joined = joined - 1000 WHERE id = ?", ana.memberId);
    });
    const device = await Device.connect(ana);
    const { cookie } = await google("nine");
    await sync(cookie, { add: [ben] });
    expect((await sync(cookie, { add: [ana] })).account!.groups).toEqual([ben]);
    // Not 4403, which would make the device delete its lists.
    expect(await device.closeCode()).toBe(1012);
    expect(await members(ben)).toEqual([{ id: ben.memberId, name: "Ben", role: "owner" }]);
    const joined = await inside(ben, (group) => group.members()[0].joined);
    expect(joined).toBeLessThan(Date.now() - 900);
  });

  it("takes a working membership over one that was removed", async () => {
    const ana = await createGroup();
    const ben = await join(ana);
    const { cookie } = await google("ten");
    await sync(cookie, { add: [ben] });
    await call("DELETE", `/${ana.groupId}/members/${ben.memberId}`, { token: ana.token });
    const back = await join(ana);
    expect((await sync(cookie, { add: [back] })).account!.groups).toEqual([back]);
  });

  it("handles two devices adding the same group at once", async () => {
    const ana = await createGroup();
    const [b, c] = [await join(ana, "B"), await join(ana, "C")];
    const { cookie } = await google("eleven");
    await Promise.all([sync(cookie, { add: [b] }), sync(cookie, { add: [c] })]);
    const { groups } = (await sync(cookie)).account!;
    expect(groups).toHaveLength(1);
    expect((await members(ana)).map((m) => m.id).sort()).toEqual(
      [ana.memberId, groups[0]!.memberId].sort(),
    );
  });

  it("drops a group the person left, unless they are in it as someone else by now", async () => {
    const ana = await createGroup();
    const { cookie } = await google("twelve");
    await sync(cookie, { add: [ana] });
    const { groupId, memberId } = ana;
    const stale = await sync(cookie, { left: [{ groupId, memberId: "someone-else" }] });
    expect(stale.account!.groups).toEqual([ana]);
    expect((await sync(cookie, { left: [{ groupId, memberId }] })).account!.groups).toEqual([]);
  });

  it("has a limit", async () => {
    const { cookie } = await google("thirteen");
    await inAccount("thirteen", (sql) => {
      for (let i = 0; i < LIMITS.groupsPerAccount; i++) {
        sql.exec("INSERT INTO groups VALUES (?, 'm', 'm.t')", String(i));
      }
    });
    const { account } = await sync(cookie, { add: [await createGroup()] });
    expect(account!.groups).toHaveLength(LIMITS.groupsPerAccount);
  });
});
