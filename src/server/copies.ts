import type { Credentials } from "../shared/protocol";
import type { Env } from "./env";

/**
 * The group that holds someone's private copy after they were removed from `groupId`. Its id follows
 * from who they were, so every device they have finds the same one, even if the old group is gone.
 */
export const copyFor = (env: Env, groupId: string, memberId: string) =>
  env.GROUPS.get(env.GROUPS.idFromName(`copy:${groupId}:${memberId}`));

/** Finds the copy that belongs to a membership that no longer works. The same token opens it. */
export async function findCopy(
  env: Env,
  groupId: string,
  token: string,
): Promise<Credentials | null> {
  const memberId = token.split(".")[0]!;
  const copy = copyFor(env, groupId, memberId);
  return (await copy.isMember(token)) ? { groupId: copy.id.toString(), memberId, token } : null;
}
