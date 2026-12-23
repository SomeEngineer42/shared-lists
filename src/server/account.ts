import { DurableObject } from "cloudflare:workers";
import { LIMITS, SESSION_LIFETIME, SESSION_REFRESH } from "../shared/limits";
import type { AccountData, AccountInfo, Credentials, LeftGroup } from "../shared/protocol";
import { findCopy } from "./copies";
import { randomToken, sha256 } from "./crypto";
import type { Env } from "./env";
import type { GooglePerson } from "./google";

type GroupRow = { group_id: string; member_id: string; token: string };

/**
 * One person's account: which groups they are in, and the browsers they are signed in on. The lists
 * themselves stay in the groups, so nothing here is read or written while people use their lists.
 */
export class Account extends DurableObject<Env> {
  private readonly sql = this.ctx.storage.sql;

  /** Creates the account on the first sign-in, and starts a session. */
  async signIn(person: GooglePerson): Promise<{ session: string; isNew: boolean }> {
    const secret = randomToken(24);
    const hash = await sha256(secret);
    const now = Date.now();
    const isNew = !this.exists();
    this.ctx.storage.transactionSync(() => {
      if (isNew) {
        this.sql.exec(`
          CREATE TABLE profile (
            id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, created INTEGER NOT NULL
          );
          CREATE TABLE sessions (hash TEXT PRIMARY KEY, seen INTEGER NOT NULL) WITHOUT ROWID;
          CREATE TABLE groups (
            group_id TEXT PRIMARY KEY, member_id TEXT NOT NULL, token TEXT NOT NULL
          ) WITHOUT ROWID;
        `);
      }
      this.sql.exec(
        `INSERT INTO profile (id, name, email, created) VALUES (1, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name, email = excluded.email`,
        person.name.slice(0, LIMITS.memberName).trim(),
        person.email.slice(0, LIMITS.email),
        now,
      );
      this.sql.exec("DELETE FROM sessions WHERE seen <= ?", now - SESSION_LIFETIME);
      this.sql.exec(
        `DELETE FROM sessions WHERE hash IN
           (SELECT hash FROM sessions ORDER BY seen DESC LIMIT -1 OFFSET ?)`,
        LIMITS.sessionsPerAccount - 1,
      );
      this.sql.exec("INSERT INTO sessions (hash, seen) VALUES (?, ?)", hash, now);
    });
    return { session: `${this.ctx.id.toString()}.${secret}`, isNew };
  }

  async signOut(secret: string): Promise<void> {
    const hash = await sha256(secret);
    if (this.exists()) this.sql.exec("DELETE FROM sessions WHERE hash = ?", hash);
  }

  /**
   * Takes in the groups a device has that the account doesn't, drops the ones the person left, and
   * returns what the account has now. Returns null if the session is no longer valid, and "deleted"
   * if there is no account any more.
   */
  async sync(
    secret: string,
    add: Credentials[],
    left: LeftGroup[],
  ): Promise<{ account: AccountInfo; refreshed: boolean } | "deleted" | null> {
    const hash = await sha256(secret);
    // Only accounts that existed have an id, so one without data was deleted.
    if (!this.exists()) return "deleted";
    const session = this.session(hash);
    if (!session) return null;
    const now = Date.now();
    const refreshed = session.seen <= now - SESSION_REFRESH;
    if (refreshed) this.sql.exec("UPDATE sessions SET seen = ? WHERE hash = ?", now, hash);

    for (const { groupId, memberId } of left) {
      // The account may be in the group as another member by now, and that one stays.
      this.sql.exec("DELETE FROM groups WHERE group_id = ? AND member_id = ?", groupId, memberId);
    }
    for (const credentials of add) await this.addGroup(credentials);
    // Another device may have deleted the account while the groups were asked.
    if (!this.exists()) return "deleted";

    const profile = this.sql
      .exec<{ name: string; email: string }>("SELECT name, email FROM profile")
      .one();
    const groups = this.groups().map((g) => ({
      groupId: g.group_id,
      memberId: g.member_id,
      token: g.token,
    }));
    return { account: { ...profile, groups }, refreshed };
  }

  /** What the account holds besides its groups, or null if the session is no longer valid. */
  async export(secret: string): Promise<AccountData | null> {
    const hash = await sha256(secret);
    if (!this.exists() || !this.session(hash)) return null;
    const profile = this.sql
      .exec<{ name: string; email: string; created: number }>(
        "SELECT name, email, created FROM profile",
      )
      .one();
    const sessions = this.sql.exec<{ seen: number }>("SELECT seen FROM sessions ORDER BY seen DESC");
    return { ...profile, sessions: sessions.toArray().map((s) => s.seen) };
  }

  /**
   * Leaves every group and then deletes the account. A group with nobody else in it is deleted, and
   * one that loses its last owner gets a new one. If a group can't be reached this throws, and the
   * account stays with the groups that are left, so that trying again finishes the job.
   */
  async delete(secret: string): Promise<boolean> {
    const hash = await sha256(secret);
    if (!this.exists() || !this.session(hash)) return false;
    // Read again each time, because another device may add a group in the meantime.
    for (;;) {
      const group = this.exists() ? this.groups()[0] : undefined;
      if (!group) break;
      const id = this.env.GROUPS.idFromString(group.group_id);
      const left = await this.env.GROUPS.get(id).removeMember(group.token, group.member_id);
      // Refused only if they are no longer in the group. Then they may have a copy to delete.
      if (!left.ok) await this.addCopy(group);
      if (this.exists()) {
        this.sql.exec(
          "DELETE FROM groups WHERE group_id = ? AND token = ?",
          group.group_id,
          group.token,
        );
      }
    }
    await this.ctx.storage.deleteAll();
    return true;
  }

  private async addGroup(offered: Credentials): Promise<void> {
    let id: DurableObjectId;
    try {
      id = this.env.GROUPS.idFromString(offered.groupId);
    } catch {
      return;
    }
    for (;;) {
      const stored = this.group(offered.groupId);
      if (stored?.token === offered.token) return;
      if (!stored && this.groups().length >= LIMITS.groupsPerAccount) return;
      // The group checks the token, so nothing but real memberships can be stored here.
      const keep = await this.env.GROUPS.get(id).claim(offered.token, stored?.token ?? null);
      if (!this.exists()) return;
      // Another device may have added the same group in the meantime. Then the two are compared.
      if (this.group(offered.groupId)?.token !== stored?.token) continue;
      if (keep === "offered") {
        this.sql.exec(
          "INSERT OR REPLACE INTO groups (group_id, member_id, token) VALUES (?, ?, ?)",
          offered.groupId,
          offered.token.split(".")[0]!,
          offered.token,
        );
        // They were removed and joined again before any device had asked for the copy.
        if (stored) await this.addCopy(stored);
      }
      return;
    }
  }

  /** Takes in the private copy that a membership that no longer works left behind, if there is one. */
  private async addCopy({ group_id, token }: GroupRow): Promise<void> {
    const copy = await findCopy(this.env, group_id, token);
    if (!copy || !this.exists()) return;
    this.sql.exec(
      "INSERT OR IGNORE INTO groups (group_id, member_id, token) VALUES (?, ?, ?)",
      copy.groupId,
      copy.memberId,
      copy.token,
    );
  }

  private exists(): boolean {
    return (
      this.sql
        .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'profile'")
        .toArray().length > 0
    );
  }

  private session(hash: string): { seen: number } | undefined {
    return this.sql
      .exec<{ seen: number }>(
        "SELECT seen FROM sessions WHERE hash = ? AND seen > ?",
        hash,
        Date.now() - SESSION_LIFETIME,
      )
      .toArray()[0];
  }

  private group(id: string): GroupRow | undefined {
    return this.sql.exec<GroupRow>("SELECT * FROM groups WHERE group_id = ?", id).toArray()[0];
  }

  private groups(): GroupRow[] {
    return this.sql.exec<GroupRow>("SELECT * FROM groups").toArray();
  }
}
