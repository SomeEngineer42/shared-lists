import { LIMITS, SESSION_LIFETIME } from "../shared/limits";
import type { AccountAnswer, Credentials, LeftGroup } from "../shared/protocol";
import type { Env } from "./env";
import { finishGoogleSignIn, googleReady, googleSignInUrl, newAttempt } from "./google";
import { recordError } from "./metrics";

// The __Host- prefix makes browsers refuse the cookie from any other site, including subdomains.
const SESSION = "__Host-session";
const ATTEMPT = "__Host-signin";
const ATTEMPT_SECONDS = 10 * 60;

function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(/;\s*/)) {
    if (part.startsWith(`${name}=`)) return part.slice(name.length + 1);
  }
  return null;
}

const cookie = (name: string, value: string, seconds: number) =>
  `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;

const sessionCookie = (session: string) => cookie(SESSION, session, SESSION_LIFETIME / 1000);

function redirect(to: string, ...cookies: string[]): Response {
  const headers = new Headers({ Location: to, "Cache-Control": "no-store" });
  for (const value of cookies) headers.append("Set-Cookie", value);
  return new Response(null, { status: 302, headers });
}

/** Finds the account a session belongs to. The account itself checks the secret. */
function openSession(request: Request, env: Env) {
  const session = readCookie(request, SESSION);
  const [id, secret] = (session ?? "").split(".");
  if (!session || !id || !secret) return null;
  try {
    return { session, secret, account: env.ACCOUNTS.get(env.ACCOUNTS.idFromString(id)) };
  } catch {
    return null;
  }
}

/** Sends the person to Google. */
export async function startGoogle(request: Request, env: Env): Promise<Response> {
  if (!googleReady(env)) return redirect("/?signin=failed");
  const attempt = newAttempt();
  const { state, nonce, verifier } = attempt;
  return redirect(
    await googleSignInUrl(env, new URL(request.url).origin, attempt),
    cookie(ATTEMPT, [state, nonce, verifier].join("."), ATTEMPT_SECONDS),
  );
}

/** Google sends the person back here. The app reads the outcome from the address it opens with. */
export async function finishGoogle(request: Request, env: Env): Promise<Response> {
  const { origin, searchParams } = new URL(request.url);
  const done = (outcome: string, ...cookies: string[]) =>
    redirect(`/?signin=${outcome}`, cookie(ATTEMPT, "", 0), ...cookies);

  const [state, nonce, verifier] = (readCookie(request, ATTEMPT) ?? "").split(".");
  if (!googleReady(env) || !state || !nonce || !verifier) return done("failed");
  if (searchParams.get("state") !== state) return done("failed");
  if (searchParams.get("error") === "access_denied") return done("cancelled");
  const code = searchParams.get("code");
  if (!code) return done("failed");

  try {
    const person = await finishGoogleSignIn(env, origin, code, { state, nonce, verifier });
    if (!person) return done("failed");
    const account = env.ACCOUNTS.get(env.ACCOUNTS.idFromName(`google:${person.id}`));
    const { session, isNew } = await account.signIn(person);
    return done(isNew ? "new" : "ok", sessionCookie(session));
  } catch (error) {
    recordError(env, "Google sign-in", error);
    return done("failed");
  }
}

/** Browsers say where a request comes from, so another site can't act for someone signed in here. */
export const fromAnotherSite = (request: Request): boolean =>
  !["same-origin", null].includes(request.headers.get("Sec-Fetch-Site"));

export async function syncAccount(
  request: Request,
  env: Env,
  body: Record<string, unknown>,
): Promise<Response> {
  const answer: AccountAnswer = { google: googleReady(env), account: null };
  const headers = new Headers({ "Cache-Control": "no-store" });
  const open = openSession(request, env);
  if (open) {
    const result = await open.account.sync(
      open.secret,
      readList(body.add, isCredentials),
      readList(body.left, isLeftGroup),
    );
    if (result === "deleted") answer.deleted = true;
    else answer.account = result?.account ?? null;
    if (!answer.account) headers.set("Set-Cookie", cookie(SESSION, "", 0));
    else if (result !== "deleted" && result?.refreshed) {
      headers.set("Set-Cookie", sessionCookie(open.session));
    }
  }
  return Response.json(answer, { headers });
}

export async function signOut(request: Request, env: Env): Promise<Response> {
  const open = openSession(request, env);
  if (open) await open.account.signOut(open.secret);
  return Response.json(null, {
    headers: { "Cache-Control": "no-store", "Set-Cookie": cookie(SESSION, "", 0) },
  });
}

/** Null when nobody is signed in on this browser. */
export async function exportAccount(request: Request, env: Env): Promise<Response> {
  const open = openSession(request, env);
  return Response.json(open && (await open.account.export(open.secret)), {
    headers: { "Cache-Control": "no-store" },
  });
}

/** Returns null when nobody is signed in on this browser, and then nothing was deleted. */
export async function deleteAccount(request: Request, env: Env): Promise<Response | null> {
  const open = openSession(request, env);
  if (!open || !(await open.account.delete(open.secret))) return null;
  return Response.json(null, {
    headers: { "Cache-Control": "no-store", "Set-Cookie": cookie(SESSION, "", 0) },
  });
}

const isText = (value: unknown): value is string =>
  typeof value === "string" && value !== "" && value.length <= 100;

const isLeftGroup = (value: any): value is LeftGroup =>
  isText(value?.groupId) && isText(value?.memberId);

const isCredentials = (value: any): value is Credentials =>
  isLeftGroup(value) && isText((value as Credentials).token);

function readList<T>(value: unknown, check: (entry: unknown) => entry is T): T[] {
  return Array.isArray(value) ? value.slice(0, LIMITS.groupsPerAccount).filter(check) : [];
}
