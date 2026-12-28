import { randomToken } from "./crypto";
import type { Env } from "./env";
import { recordError } from "./metrics";

/** What Google says about the person who signed in. */
export interface GooglePerson {
  /** Never changes and is never reused, unlike an email address. */
  id: string;
  name: string;
  email: string;
}

/** Kept in a cookie while the person is at Google, to prove that the answer belongs to this browser. */
export interface Attempt {
  state: string;
  nonce: string;
  verifier: string;
}

export const newAttempt = (): Attempt => ({
  state: randomToken(16),
  nonce: randomToken(16),
  verifier: randomToken(32),
});

/** False until both secrets are set, and then the app doesn't offer Google. */
export const googleReady = (env: Env): boolean =>
  Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);

const callback = (origin: string) => `${origin}/api/auth/google/callback`;

export async function googleSignInUrl(env: Env, origin: string, attempt: Attempt): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(attempt.verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
  const url = new URL("/o/oauth2/v2/auth", env.GOOGLE_TEST_SERVER ?? "https://accounts.google.com");
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID!,
    redirect_uri: callback(origin),
    response_type: "code",
    scope: "openid email profile",
    state: attempt.state,
    nonce: attempt.nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    // Shared computers are common in a household, so Google always asks which account to use.
    prompt: "select_account",
  }).toString();
  return url.toString();
}

/** Exchanges the code Google sent back for the person's details. Returns null if Google refuses. */
export async function finishGoogleSignIn(
  env: Env,
  origin: string,
  code: string,
  attempt: Attempt,
): Promise<GooglePerson | null> {
  const url = new URL("/token", env.GOOGLE_TEST_SERVER ?? "https://oauth2.googleapis.com");
  const response = await fetch(url, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      code_verifier: attempt.verifier,
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: callback(origin),
    }),
  });
  const answer = (await response.json()) as { id_token?: string; error?: string };
  if (!response.ok || !answer.id_token) {
    // Such as "invalid_client" when the secret is wrong. The health check shows it.
    recordError(env, "Google refused a sign-in", answer.error);
    return null;
  }

  // The token came straight from Google over HTTPS, so its signature doesn't need checking.
  const claims = readClaims(answer.id_token);
  const issuers = ["https://accounts.google.com", "accounts.google.com"];
  if (
    !issuers.includes(claims.iss as string) ||
    claims.aud !== env.GOOGLE_CLIENT_ID ||
    claims.nonce !== attempt.nonce ||
    !(Number(claims.exp) * 1000 > Date.now()) ||
    typeof claims.sub !== "string" ||
    claims.sub === ""
  ) {
    recordError(env, "Google sign-in", "The answer was not for this sign-in");
    return null;
  }
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const email = text(claims.email);
  return {
    id: claims.sub,
    email,
    name: text(claims.given_name) || text(claims.name) || email.split("@")[0]!,
  };
}

function readClaims(token: string): Record<string, unknown> {
  const part = (token.split(".")[1] ?? "").replaceAll("-", "+").replaceAll("_", "/");
  const bytes = Uint8Array.from(atob(part), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}
