import { expect, it } from "vitest";
// @ts-expect-error It is plain JavaScript, so that it runs without a build.
import { DAILY, describeApp, judgeApp, judgeUse } from "../.claude/skills/health/scripts/health.mjs";

const levels = (findings: { level: string }[]) => findings.map((f) => f.level);
const written = (...shares: number[]) => ({
  "Rows written": shares.map((s) => s * DAILY["Rows written"]),
});
const row = (kind: string, a: string, b: string, n: number, slow = 50) => ({
  kind,
  a,
  b,
  c: "",
  n,
  slow,
  latest: "2026-12-28 12:00:00",
});

it("asks for the paid plan only when use is regularly high", () => {
  expect(levels(judgeUse(written(0, 0, 0, 0, 0, 0, 0, 0.1)))).toEqual(["ok"]);
  expect(levels(judgeUse(written(0, 0.7, 0, 0.7, 0, 0, 0, 0.7)))).toEqual(["watch"]);
  expect(levels(judgeUse(written(0, 0.7, 0, 0.7, 0, 0, 0.7, 0)))).toEqual(["act"]);
  expect(levels(judgeUse(written(0, 0, 0, 0, 0, 0, 0, 0.95)))).toEqual(["act"]);
});

it("tells a few crashes from many, and slow requests from rare ones", () => {
  const sync = "GET /api/groups/:id/sync";
  const crashes = (n: number) => judgeApp([row("request", sync, "ok", 1000), row("request", sync, "crash", n)]);
  expect(crashes(0)[0].level).toBe("ok");
  expect(crashes(2)[0].level).toBe("watch");
  expect(crashes(50)[0].level).toBe("act");
  expect(levels(judgeApp([row("request", sync, "ok", 19, 5000)]))).toEqual(["ok", "ok"]);
  expect(levels(judgeApp([row("request", sync, "ok", 20, 5000)]))).toEqual(["ok", "ok", "watch"]);
});

it("reports errors, app crashes and failing sign-ins", () => {
  const callback = "GET /api/auth/google/callback";
  const findings = judgeApp([
    row("error", "Google refused a sign-in", "Error", 3),
    row("problem", "TypeError", "index-Ab.js:1:2", 1),
    row("request", callback, "ok", 4),
    row("request", callback, "failed", 3),
    row("request", callback, "cancelled", 9),
  ]);
  expect(levels(findings)).toEqual(["ok", "act", "watch", "watch"]);
  expect(findings[2].text).toContain("TypeError at index-Ab.js:1:2");
});

it("adds up what isn't good or bad by itself", () => {
  const notes = describeApp([
    row("request", "POST /api/groups", "ok", 2),
    row("request", "POST /api/groups", "too-many-requests", 5),
    row("push", "held", "", 1),
  ]);
  expect(notes).toMatchObject({
    "Groups made": 2,
    "Refused: too many requests from one address": 5,
    "Refused: used up the changes for the day": 1,
  });
});
