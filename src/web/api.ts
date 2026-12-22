import type { ApiError, Credentials, Invite } from "../shared/protocol";

const MESSAGES: Record<ApiError | "offline" | "server", string> = {
  "bad-request": "That didn’t work. Check what you typed and try again.",
  "not-found": "That doesn’t exist any more.",
  forbidden: "Only an owner can do that.",
  "invite-invalid": "This invite link has expired or was cancelled. Ask for a new one.",
  "group-full": "This group is full.",
  "too-many-requests": "That was a lot at once. Wait a minute and try again.",
  offline: "You need to be online for this. Check your connection and try again.",
  server: "The service isn’t answering right now. Try again in a few minutes.",
};

/** An error whose message can be shown as it is. */
export class RequestError extends Error {
  constructor(readonly code: keyof typeof MESSAGES) {
    super(MESSAGES[code]);
  }
}

async function request<T>(
  method: string,
  path: string,
  options: { body?: unknown; token?: string } = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/groups${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(options.token && { Authorization: `Bearer ${options.token}` }),
      },
      ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
    });
  } catch {
    throw new RequestError("offline");
  }
  const body = await response.json().catch(() => null);
  if (response.ok) return body as T;
  const code = (body as { error?: string } | null)?.error ?? "";
  throw new RequestError(Object.hasOwn(MESSAGES, code) ? (code as ApiError) : "server");
}

export const api = {
  createGroup: (name: string, memberName: string) =>
    request<Credentials>("POST", "", { body: { name, memberName } }),
  preview: (groupId: string, invite: string) =>
    request<{ name: string; members: number }>("POST", `/${groupId}/preview`, { body: { invite } }),
  join: (groupId: string, invite: string, memberName: string) =>
    request<Credentials>("POST", `/${groupId}/join`, { body: { invite, memberName } }),

  invite: ({ groupId, token }: Credentials) =>
    request<Invite>("POST", `/${groupId}/invite`, { token }),
  cancelInvite: ({ groupId, token }: Credentials) =>
    request<null>("DELETE", `/${groupId}/invite`, { token }),
  update: (
    { groupId, token }: Credentials,
    patch: { name?: string; membersCanInvite?: boolean },
  ) => request<null>("PATCH", `/${groupId}`, { token, body: patch }),
  makeOwner: ({ groupId, token }: Credentials, memberId: string) =>
    request<null>("POST", `/${groupId}/owners/${memberId}`, { token }),
  remove: ({ groupId, token }: Credentials, memberId: string) =>
    request<null>("DELETE", `/${groupId}/members/${memberId}`, { token }),
};
