import { DurableObject } from "cloudflare:workers";
import { LIMITS, SESSION_LIFETIME, SESSION_REFRESH } from "../shared/limits";
import type { AccountInfo, Credentials, LeftGroup } from "../shared/protocol";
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
   * returns what the account has now. Returns null if the session is no longer valid.
   */
  async sync(
    secret: string,
    add: Credentials[],
    left: LeftGroup[],
  ): Promise<{ account: AccountInfo; refreshed: boolean } | null> {
    const hash = await sha256(secret);
    if (!this.exists()) return null;
    const now = Date.now();
    const [session] = this.sql.exec<{ seen: number }>(
      "SELECT seen FROM sessions WHERE hash = ?",
      hash,
    );
    if (!session || session.seen <= now - SESSION_LIFETIME) return null;
    const refreshed = session.seen <= now - SESSION_REFRESH;
    if (refreshed) this.sql.exec("UPDATE sessions SET seen = ? WHERE hash = ?", now, hash);

    for (const { groupId, memberId } of left) {
      // The account may be in the group as another member by now, and that one stays.
      this.sql.exec("DELETE FROM groups WHERE group_id = ? AND member_id = ?", groupId, memberId);
    }
    for (const credentials of add) await this.addGroup(credentials);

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
      // Another device may have added the same group in the meantime. Then the two are compared.
      if (this.group(offered.groupId)?.token !== stored?.token) continue;
      if (keep === "offered") {
        this.sql.exec(
          "INSERT OR REPLACE INTO groups (group_id, member_id, token) VALUES (?, ?, ?)",
          offered.groupId,
          offered.token.split(".")[0]!,
          offered.token,
        );
      }
      return;
    }
  }

  private exists(): boolean {
    return (
      this.sql
        .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'profile'")
        .toArray().length > 0
    );
  }

  private group(id: string): GroupRow | undefined {
    return this.sql.exec<GroupRow>("SELECT * FROM groups WHERE group_id = ?", id).toArray()[0];
  }

  private groups(): GroupRow[] {
    return this.sql.exec<GroupRow>("SELECT * FROM groups").toArray();
  }
}
