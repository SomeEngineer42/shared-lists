// Checks the live service and prints what it finds. SKILL.md explains how to run and read it.
// Reads from Cloudflare. The only thing it writes is a group of its own, which it deletes again.
import { pathToFileURL } from "node:url";

const SITE = process.env.LISTFELLOW_SITE ?? "https://shared-lists.someengineer42.workers.dev";
const CLOUDFLARE = "https://api.cloudflare.com/client/v4";
const WORKER = "shared-lists";
const DAYS = 7;

/**
 * What Cloudflare's free plan allows the whole account per day (UTC). Going over stops the service
 * until midnight UTC. From developers.cloudflare.com: /workers/platform/limits,
 * /durable-objects/platform/pricing and /analytics/analytics-engine/pricing, read on 2026-12-28.
 */
export const DAILY = {
  "Worker requests": 100_000,
  "Group and account requests": 100_000,
  "Rows written": 100_000,
  "Rows read": 5_000_000,
  "Running time (GB-s)": 13_000,
  "Metrics recorded": 100_000,
};
/** The plan is to pay for Cloudflare's $5 plan once use regularly passes this share of a limit. */
const BUSY = 0.6;
/** What "regularly" means here: this many of the last seven full days. */
const BUSY_DAYS = 3;

const percent = (share) => `${share < 0.1 ? (share * 100).toFixed(1) : Math.round(share * 100)}%`;
const day = (offset) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
const sum = (rows, value) => rows.reduce((total, row) => total + Number(value(row)), 0);

// ---- What the numbers mean. Each returns findings: { level: "act" | "watch" | "ok", text } ----

/** `use` holds one number per day for each limit, the last one being today so far. */
export function judgeUse(use) {
  return Object.entries(use).map(([name, days]) => {
    const shares = days.map((n) => n / DAILY[name]);
    const today = shares.at(-1);
    const busy = shares.slice(0, -1).filter((s) => s > BUSY).length;
    const top = Math.max(...shares);
    const text = `${name}: ${percent(today)} of the free limit so far today, ${percent(top)} on the busiest day.`;
    if (today >= 0.9) return { level: "act", text: `${text} The service stops at 100%.` };
    if (busy >= BUSY_DAYS) {
      return { level: "act", text: `${text} Over ${percent(BUSY)} on ${busy} of ${days.length - 1} days: time for the $5 plan.` };
    }
    return { level: top > BUSY ? "watch" : "ok", text };
  });
}

/** `rows` are { kind, a, b, c, n, slow, latest }, grouped by kind and the three texts. */
export function judgeApp(rows) {
  const of = (kind) => rows.filter((r) => r.kind === kind);
  const findings = [];
  const requests = of("request");
  const total = sum(requests, (r) => r.n);
  const crashes = requests.filter((r) => r.b === "crash");
  const crashed = sum(crashes, (r) => r.n);
  findings.push({
    level: crashed === 0 ? "ok" : crashed / total > 0.01 ? "act" : "watch",
    text: `${crashed} of ${total} requests crashed.`,
  });
  for (const r of of("error")) {
    findings.push({
      level: r.a === "Google refused a sign-in" ? "act" : "watch",
      text: `Server error, ${r.n} times, last ${r.latest} UTC: ${r.a}: ${r.b} ${r.c}`,
    });
  }
  for (const r of of("problem")) {
    findings.push({
      level: "watch",
      text: `App crash in a browser, ${r.n} times, last ${r.latest} UTC: ${r.a} at ${r.b}`,
    });
  }
  const signIns = requests.filter((r) => r.a === "GET /api/auth/google/callback");
  const failed = sum(signIns.filter((r) => r.b === "failed"), (r) => r.n);
  const worked = sum(signIns.filter((r) => r.b === "ok" || r.b === "new"), (r) => r.n);
  findings.push({
    level: failed >= 3 && failed > worked / 4 ? "watch" : "ok",
    text: `Google sign-ins: ${worked} worked, ${failed} failed.`,
  });
  for (const r of requests.filter((r) => r.b === "ok" && r.n >= 20 && r.slow > 2000)) {
    findings.push({ level: "watch", text: `Slow: 1 in 20 of ${r.a} takes over ${Math.round(r.slow)} ms.` });
  }
  return findings;
}

/** Numbers that are neither good nor bad by themselves. */
export function describeApp(rows) {
  const count = (test) => sum(rows.filter(test), (r) => r.n);
  const request = (route, outcome) => (r) => r.kind === "request" && r.a === route && r.b === outcome;
  const push = (outcome) => (r) => r.kind === "push" && r.a === outcome;
  const refused = (reason) => (r) => r.kind === "refused" && r.a === reason;
  return {
    "Groups made": count(request("POST /api/groups", "ok")),
    "People and systems that joined a group": count(request("POST /api/groups/:id/join", "ok")),
    "Changes saved, in batches": count(push("ok")),
    "Refused: too many requests from one address": count((r) => r.kind === "request" && r.b === "too-many-requests"),
    "Refused: used up the changes for the day": count(push("held")),
    "Refused: group is full": count(push("full")),
    "Refused: change not valid": count(push("invalid")),
    "Cut off: messages too fast": count(refused("too-fast")),
    "Cut off: message not valid": count(refused("bad-message")),
    "Turned away: group is gone": count(refused("no-group")),
    "Turned away: no longer a member": count(refused("not-member")),
  };
}

// ---- Asking ----

/** Uses the live service the way someone new would, and cleans up. */
async function tryService() {
  const call = async (method, path, { token, body } = {}) => {
    const start = performance.now();
    const response = await fetch(SITE + path, {
      method,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      ...(body && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`${method} ${path.replace(/[0-9a-f]{64}/, ":id")} answered ${response.status}`);
    return { text: await response.text(), ms: Math.round(performance.now() - start) };
  };
  const page = await call("GET", "/");
  if (!page.text.includes('id="app"')) throw new Error("The page that opens is not the app");
  const made = await call("POST", "/api/groups", { body: { name: "Health check", memberName: "Health check" } });
  const { groupId, memberId, token } = JSON.parse(made.text);
  try {
    await call("GET", `/api/groups/${groupId}/me`, { token });
  } finally {
    // The only member leaving deletes the group.
    await call("DELETE", `/api/groups/${groupId}/members/${memberId}`, { token });
  }
  return `The app opens (${page.ms} ms), and a group can be made (${made.ms} ms), read and deleted.`;
}

async function cloudflare(path, body) {
  const response = await fetch(CLOUDFLARE + path, {
    ...(body && { method: "POST", body }),
    // Where the network adds the token itself, any value will do here.
    headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_READ_TOKEN ?? "added-by-the-network"}` },
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Cloudflare answered ${response.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function findAccount() {
  if (process.env.CLOUDFLARE_ACCOUNT_ID) return process.env.CLOUDFLARE_ACCOUNT_ID;
  const { result } = await cloudflare("/accounts");
  if (result.length !== 1) {
    throw new Error(`The token opens ${result.length} accounts. Set CLOUDFLARE_ACCOUNT_ID to the right one.`);
  }
  return result[0].id;
}

async function graph(account, dataset, fields) {
  const query = `{ viewer { accounts(filter: { accountTag: "${account}" }) {
    rows: ${dataset}(limit: 1000, filter: { date_geq: "${day(DAYS)}", date_leq: "${day(0)}" }) { ${fields} }
  } } }`;
  const { data, errors } = await cloudflare("/graphql", JSON.stringify({ query }));
  if (errors?.length) throw new Error(`${dataset}: ${errors[0].message}`);
  return data.viewer.accounts[0].rows;
}

const metrics = async (account, sql) =>
  (await cloudflare(`/accounts/${account}/analytics_engine/sql`, sql)).data;

/** One total per day, oldest first, with 0 for days without any. */
const perDay = (rows, value) =>
  Array.from({ length: DAYS + 1 }, (_, i) =>
    sum(rows.filter((r) => (r.dimensions?.date ?? r.day.slice(0, 10)) === day(DAYS - i)), value),
  );

const SINCE = `timestamp >= toDateTime('${day(DAYS)} 00:00:00')`;

async function main() {
  const findings = [];
  /** Goes on without what can't be read, but never lets it pass for healthy. */
  const part = async (what, action) => {
    try {
      return await action();
    } catch (error) {
      const cause = error.cause ? ` (${error.cause.message ?? error.cause})` : "";
      findings.push({ level: "unknown", text: `${what}: ${error.message}${cause}` });
      return null;
    }
  };

  try {
    findings.push({ level: "ok", text: await tryService() });
  } catch (error) {
    findings.push({ level: "act", text: `The live service doesn't work from here: ${error.message}` });
  }

  const account = await part("Cloudflare's numbers", findAccount);
  const notes = [];
  if (account) {
    const use = {};
    await part("Worker requests", async () => {
      const rows = await graph(
        account,
        "workersInvocationsAdaptive",
        "sum { requests errors } dimensions { date scriptName status }",
      );
      use["Worker requests"] = perDay(rows, (r) => r.sum.requests);
      const failed = rows.filter((r) => r.dimensions.scriptName === WORKER && r.sum.errors > 0);
      for (const r of failed) {
        findings.push({
          level: "watch",
          text: `Cloudflare counted ${r.sum.errors} failed runs on ${r.dimensions.date}: ${r.dimensions.status}`,
        });
      }
    });
    await part("Group and account requests", async () => {
      const rows = await graph(
        account,
        "durableObjectsInvocationsAdaptiveGroups",
        "sum { requests } dimensions { date }",
      );
      use["Group and account requests"] = perDay(rows, (r) => r.sum.requests);
    });
    await part("Rows and running time", async () => {
      const rows = await graph(
        account,
        "durableObjectsPeriodicGroups",
        "sum { activeTime rowsRead rowsWritten } dimensions { date }",
      );
      use["Rows written"] = perDay(rows, (r) => r.sum.rowsWritten);
      use["Rows read"] = perDay(rows, (r) => r.sum.rowsRead);
      // Microseconds, for objects that are each billed as 128 MB.
      use["Running time (GB-s)"] = perDay(rows, (r) => (r.sum.activeTime / 1e6) * 0.128);
    });
    await part("Metrics recorded", async () => {
      const rows = await metrics(
        account,
        `SELECT toStartOfDay(timestamp) AS day, SUM(_sample_interval) AS n,
           sumIf(_sample_interval, index1 = 'visit') AS visits
         FROM listfellow WHERE ${SINCE} GROUP BY day ORDER BY day`,
      );
      use["Metrics recorded"] = perDay(rows, (r) => r.n);
      notes.push(`Visits per day, oldest first, today last: ${perDay(rows, (r) => r.visits).join(", ")}`);
    });
    findings.push(...judgeUse(use));

    await part("What the app recorded", async () => {
      const found = await metrics(
        account,
        `SELECT index1 AS kind, blob1 AS a, blob2 AS b, blob3 AS c, SUM(_sample_interval) AS n,
           quantileExactWeighted(0.95)(double2, _sample_interval) AS slow, max(timestamp) AS latest
         FROM listfellow WHERE ${SINCE} GROUP BY kind, a, b, c ORDER BY n DESC LIMIT 1000`,
      );
      const rows = found.map((r) => ({ ...r, n: Number(r.n), slow: Number(r.slow) }));
      findings.push(...judgeApp(rows));
      for (const [name, n] of Object.entries(describeApp(rows))) if (n > 0) notes.push(`${name}: ${n}`);
    });
  }

  console.log(`Listfellow, ${new Date().toISOString().slice(0, 16)} UTC. Counts cover today and the ${DAYS} days before.`);
  const headings = { act: "Act on this", unknown: "Could not be checked", watch: "Keep an eye on", ok: "Fine" };
  for (const [level, heading] of Object.entries(headings)) {
    const texts = findings.filter((f) => f.level === level).map((f) => f.text);
    if (texts.length > 0) console.log(`\n${heading}\n${texts.map((t) => `- ${t}`).join("\n")}`);
  }
  if (notes.length > 0) console.log(`\nFor context\n${notes.map((t) => `- ${t}`).join("\n")}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
