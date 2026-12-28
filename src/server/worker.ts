import { LIMITS } from "../shared/limits";
import type { ApiError, Credentials } from "../shared/protocol";
import { cleanName } from "../shared/validate";
import {
  deleteAccount,
  exportAccount,
  finishGoogle,
  fromAnotherSite,
  signOut,
  startGoogle,
  syncAccount,
} from "./auth";
import { findCopy } from "./copies";
import type { Env } from "./env";
import type { Result } from "./group";
import { measured, recordProblem } from "./metrics";

export { Account } from "./account";
export { Group } from "./group";

const STATUS: Record<ApiError, number> = {
  "bad-request": 400,
  "not-found": 404,
  forbidden: 403,
  "signed-out": 401,
  "invite-invalid": 410,
  "group-full": 409,
  "owner-active": 409,
  "too-many-requests": 429,
};

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const error = (code: ApiError) => json({ error: code }, STATUS[code]);
const reply = (result: Result<unknown>) =>
  result.ok ? json(result.value) : error(result.error);

async function readBody(request: Request, maxLength = 4096): Promise<Record<string, unknown>> {
  if (Number(request.headers.get("Content-Length") ?? 0) > maxLength) return {};
  const body = await request.json().catch(() => null);
  return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
}

export default {
  fetch: (request, env) => measured(request, env, () => answer(request, env)),
} satisfies ExportedHandler<Env>;

async function answer(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const address = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const [, , resource, groupId, action, target, ...rest] = url.pathname.split("/");

  if (resource === "auth" || resource === "account") {
    if (!(await env.API_LIMIT.limit({ key: address })).success) return error("too-many-requests");
    switch (`${request.method} ${url.pathname}`) {
      case "GET /api/auth/google":
        return startGoogle(request, env);
      case "GET /api/auth/google/callback":
        return finishGoogle(request, env);
      case "POST /api/auth/sign-out":
        return fromAnotherSite(request) ? error("forbidden") : signOut(request, env);
      case "POST /api/account":
        return fromAnotherSite(request)
          ? error("forbidden")
          : syncAccount(request, env, await readBody(request, 32 * 1024));
      case "GET /api/account/export":
        return fromAnotherSite(request) ? error("forbidden") : exportAccount(request, env);
      case "DELETE /api/account":
        if (fromAnotherSite(request)) return error("forbidden");
        return (await deleteAccount(request, env)) ?? error("signed-out");
      default:
        return error("not-found");
    }
  }
  if (`${request.method} ${url.pathname}` === "POST /api/problem") {
    if (!(await env.API_LIMIT.limit({ key: address })).success) return error("too-many-requests");
    if (fromAnotherSite(request)) return error("forbidden");
    return recordProblem(env, await readBody(request)) ? json(null) : error("bad-request");
  }
  if (resource !== "groups" || rest.length > 0) return error("not-found");

  const limiter = groupId ? env.API_LIMIT : env.CREATE_LIMIT;
  if (!(await limiter.limit({ key: address })).success) return error("too-many-requests");

  if (!groupId) {
    if (request.method !== "POST") return error("not-found");
    const body = await readBody(request);
    const name = cleanName(body.name, LIMITS.groupName);
    const memberName = cleanName(body.memberName, LIMITS.memberName);
    if (!name || !memberName) return error("bad-request");
    const id = env.GROUPS.newUniqueId();
    const member = await env.GROUPS.get(id).create(name, memberName);
    return json({ groupId: id.toString(), ...member } satisfies Credentials, 201);
  }

  // Only ids this service issued are accepted, so made-up ones never start a group.
  let id: DurableObjectId;
  try {
    id = env.GROUPS.idFromString(groupId);
  } catch {
    return error("not-found");
  }
  const group = env.GROUPS.get(id);
  const token = (request.headers.get("Authorization") ?? "").replace(/^Bearer /, "");

  switch (`${request.method} ${action ?? ""}${target ? "/:id" : ""}`) {
    case "GET sync":
      return group.fetch(request);
    case "POST preview": {
      const { invite } = await readBody(request);
      return typeof invite === "string"
        ? reply(await group.preview(invite))
        : error("bad-request");
    }
    case "POST join": {
      const { invite, memberName, automatic } = await readBody(request);
      const name = cleanName(memberName, LIMITS.memberName);
      if (typeof invite !== "string" || !name) return error("bad-request");
      const result = await group.join(invite, name, automatic === true);
      return result.ok
        ? json({ groupId, ...result.value } satisfies Credentials, 201)
        : error(result.error);
    }
    case "POST invite":
      return reply(await group.getInvite(token));
    case "DELETE invite":
      return reply(await group.cancelInvite(token));
    case "PATCH ": {
      const body = await readBody(request);
      const patch: { name?: string; membersCanInvite?: boolean } = {};
      if (body.name !== undefined) {
        const name = cleanName(body.name, LIMITS.groupName);
        if (!name) return error("bad-request");
        patch.name = name;
      }
      if (typeof body.membersCanInvite === "boolean") {
        patch.membersCanInvite = body.membersCanInvite;
      }
      return reply(await group.updateSettings(token, patch));
    }
    case "PATCH me": {
      const name = cleanName((await readBody(request)).name, LIMITS.memberName);
      return name ? reply(await group.renameMe(token, name)) : error("bad-request");
    }
    case "POST takeover":
      return reply(await group.askToTakeOver(token));
    case "DELETE takeover":
      return reply(await group.stopTakeover(token));
    case "GET copy":
      return json(await findCopy(env, id.toString(), token));
    case "GET me":
      return reply(await group.exportMe(token));
    case "POST owners/:id":
      return reply(await group.promote(token, target!));
    case "DELETE members/:id":
      return reply(await group.removeMember(token, target!));
    default:
      return error("not-found");
  }
}
