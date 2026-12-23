import type {
  AccountData,
  AccountAnswer,
  ApiError,
  Credentials,
  Invite,
  LeftGroup,
  MemberData,
} from "../shared/protocol";

const MESSAGES: Record<ApiError | "offline" | "server", string> = {
  "bad-request": "That didn’t work. Check what you typed and try again.",
  "not-found": "That doesn’t exist any more.",
  forbidden: "Only an owner can do that.",
  "signed-out": "You’ve been signed out. Sign in again first.",
  "invite-invalid": "This invite link has expired or was cancelled. Ask for a new one.",
  "group-full": "This group is full.",
  "owner-active": "An owner has used this group again, so nobody needs to take over.",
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
    response = await fetch(`/api${path}`, {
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
  /** Sends what the account doesn't know yet, and gets everything it has. */
  syncAccount: (add: Credentials[], left: LeftGroup[]) =>
    request<AccountAnswer>("POST", "/account", { body: { add, left } }),
  signOut: () => request<null>("POST", "/auth/sign-out"),
  exportAccount: () => request<AccountData | null>("GET", "/account/export"),
  deleteAccount: () => request<null>("DELETE", "/account"),

  createGroup: (name: string, memberName: string) =>
    request<Credentials>("POST", "/groups", { body: { name, memberName } }),
  preview: (groupId: string, invite: string) =>
    request<{ name: string; members: number }>("POST", `/groups/${groupId}/preview`, { body: { invite } }),
  join: (groupId: string, invite: string, memberName: string) =>
    request<Credentials>("POST", `/groups/${groupId}/join`, { body: { invite, memberName } }),

  invite: ({ groupId, token }: Credentials) =>
    request<Invite>("POST", `/groups/${groupId}/invite`, { token }),
  cancelInvite: ({ groupId, token }: Credentials) =>
    request<null>("DELETE", `/groups/${groupId}/invite`, { token }),
  update: (
    { groupId, token }: Credentials,
    patch: { name?: string; membersCanInvite?: boolean },
  ) => request<null>("PATCH", `/groups/${groupId}`, { token, body: patch }),
  /** The private copy someone got when they were removed, or null if there is none. */
  findCopy: ({ groupId, token }: Credentials) =>
    request<Credentials | null>("GET", `/groups/${groupId}/copy`, { token }),
  exportMe: ({ groupId, token }: Credentials) =>
    request<MemberData>("GET", `/groups/${groupId}/me`, { token }),
  makeOwner: ({ groupId, token }: Credentials, memberId: string) =>
    request<null>("POST", `/groups/${groupId}/owners/${memberId}`, { token }),
  askToTakeOver: ({ groupId, token }: Credentials) =>
    request<null>("POST", `/groups/${groupId}/takeover`, { token }),
  stopTakeover: ({ groupId, token }: Credentials) =>
    request<null>("DELETE", `/groups/${groupId}/takeover`, { token }),
  remove: ({ groupId, token }: Credentials, memberId: string) =>
    request<null>("DELETE", `/groups/${groupId}/members/${memberId}`, { token }),
};
