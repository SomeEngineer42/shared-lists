import type { Env } from "./env";

/**
 * What the live service counts about itself, for the health check in .claude/skills/health.
 * Nothing here may say who someone is or what is on their lists: no ids, names, texts or addresses.
 * The columns have no names in Cloudflare, so this is their only description. All kinds are also in
 * `index1`, and `blob1` to `blob3` and `double1` to `double2` are the values in the order given here.
 */
export type Metric =
  /** A request to the API. `outcome` is "ok", an ApiError, "crash", or how a Google sign-in ended. */
  | { kind: "request"; route: string; outcome: string; status: number; ms: number }
  /** Changes a device sent. "held" means that a member used up the changes for the day. */
  | { kind: "push"; outcome: "ok" | "held" | "full" | "invalid"; changes: number }
  /** A person opened a group for the first time that day (UTC). */
  | { kind: "visit" }
  /** A device was turned away or cut off. */
  | { kind: "refused"; reason: "no-group" | "not-member" | "too-fast" | "bad-message" }
  /** Something failed on the server. */
  | { kind: "error"; where: string; name: string; message: string }
  /** The app crashed in someone's browser. `place` is a file and position in the built app. */
  | { kind: "problem"; name: string; place: string };

export function record(env: Env, { kind, ...values }: Metric): void {
  const all = Object.values(values);
  try {
    // Cloudflare sends these after the answer, so nobody waits for them.
    env.METRICS.writeDataPoint({
      indexes: [kind],
      blobs: all.filter((v) => typeof v === "string"),
      doubles: all.filter((v) => typeof v === "number"),
    });
  } catch (error) {
    // Counting must never break the lists.
    console.error("Recording a metric failed:", error);
  }
}

export function recordError(env: Env, where: string, error: unknown): void {
  console.error(`${where}:`, error);
  const { name, message } = error instanceof Error ? error : new Error(String(error));
  // The message of a SyntaxError quotes the text that couldn't be read, which may be someone's.
  const safe = error instanceof SyntaxError ? "" : message.slice(0, 200);
  record(env, { kind: "error", where, name, message: safe });
}

const ACTIONS = new Set([
  "sync",
  "preview",
  "join",
  "invite",
  "me",
  "takeover",
  "copy",
  "owners/:id",
  "members/:id",
]);
const PATHS = new Set([
  "/api/auth/google",
  "/api/auth/google/callback",
  "/api/auth/sign-out",
  "/api/account",
  "/api/account/export",
  "/api/groups",
  "/api/problem",
]);

/** Names a request without the ids in its address. Addresses the API doesn't have are "other". */
function routeName(method: string, path: string): string {
  if (PATHS.has(path)) return `${method} ${path}`;
  const [, , resource, id, action, target, ...rest] = path.split("/");
  if (resource !== "groups" || !id || rest.length > 0) return "other";
  if (action === undefined) return `${method} /api/groups/:id`;
  const name = target ? `${action}/:id` : action;
  return ACTIONS.has(name) ? `${method} /api/groups/:id/${name}` : "other";
}

/** Answers a request with `answer`, and records how that went. */
export async function measured(
  request: Request,
  env: Env,
  answer: () => Promise<Response>,
): Promise<Response> {
  const route = routeName(request.method, new URL(request.url).pathname);
  const start = Date.now();
  const done = (outcome: string, status: number) =>
    record(env, { kind: "request", route, outcome, status, ms: Date.now() - start });
  try {
    const response = await answer();
    done(await outcomeOf(response), response.status);
    return response;
  } catch (error) {
    recordError(env, route, error);
    done("crash", 500);
    // Cloudflare answers, and counts it as an error of the Worker too.
    throw error;
  }
}

async function outcomeOf(response: Response): Promise<string> {
  const to = response.headers.get("Location");
  // A sign-in ends by sending the person back to the app, with the outcome in the address.
  if (to?.startsWith("/")) return new URLSearchParams(to.split("?")[1]).get("signin") ?? "ok";
  if (response.status < 400) return "ok";
  const body = await response
    .clone()
    .json<{ error?: string }>()
    .catch(() => null);
  return body?.error ?? "unknown";
}

/**
 * Takes a report of a crash in the app. Only the kind of error and its position in our own files are
 * accepted, because the message could quote a list, and so that nobody can store anything else.
 */
export function recordProblem(env: Env, { name, place }: Record<string, unknown>): boolean {
  if (typeof name !== "string" || !/^[A-Z][A-Za-z]{0,39}$/.test(name)) return false;
  if (typeof place !== "string" || !/^[\w-]{1,40}\.js:\d{1,6}:\d{1,8}$/.test(place)) return false;
  record(env, { kind: "problem", name, place });
  return true;
}
