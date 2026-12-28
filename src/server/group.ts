import { DurableObject } from "cloudflare:workers";
import { choiceKey, guessCategory, type CategoryId } from "../shared/categories";
import {
  DELETED_LIFETIME,
  INACTIVE_AFTER,
  INVITE_LIFETIME,
  LIMITS,
  TAKEOVER_NOTICE,
} from "../shared/limits";
import {
  mergeChoice,
  mergeItem,
  mergeList,
  mergePlace,
  mergeShop,
  type Stamped,
} from "../shared/merge";
import {
  CLOSE,
  WS_PROTOCOL,
  WS_TOKEN_PREFIX,
  type ApiError,
  type CategorySource,
  type Choice,
  type GroupInfo,
  type Invite,
  type Item,
  type ItemOp,
  type List,
  type MemberData,
  type Op,
  type Place,
  type RejectReason,
  type Role,
  type Rows,
  type ServerMessage,
  type Shop,
  type Takeover,
} from "../shared/protocol";
import { findDone, readRetyped } from "../shared/typed";
import { isOp, parseMessage } from "../shared/validate";
import { copyFor } from "./copies";
import { randomToken, sameSecret, sha256 } from "./crypto";
import type { Env } from "./env";
import { record, recordError } from "./metrics";
import { holdUntilReset, servicePace } from "./pace";

export type Result<T> = { ok: true; value: T } | { ok: false; error: ApiError };

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = (error: ApiError): Result<never> => ({ ok: false, error });

interface Settings {
  name: string;
  membersCanInvite: boolean;
  invite: Invite | null;
  copyOf?: string;
  takeover?: Takeover;
}

/**
 * Everything that changes with nearly every push, kept in one row. Written rows are the scarcest
 * part of Cloudflare's free plan, and this way a push costs one row plus one per changed item.
 */
interface State {
  seq: number;
  /** Devices that last synced before this can't be told about every deletion, so they start over. */
  purgedSeq: number;
  rows: number;
  /** UTC day that `changes` counts, by member id. */
  day: string;
  changes: Record<string, number>;
  /** When each member last opened the app or changed something, by member id. */
  active: Record<string, number>;
  /** How many copies for removed people were made on a UTC day. */
  copies?: { day: string; count: number };
}

type MemberRow = {
  id: string;
  name: string;
  role: Role;
  token: string;
  joined: number;
  /** 1 for a system such as Home Assistant, which never counts as a person in the group. */
  automatic: number;
};
type ListRow = {
  id: string;
  name: string;
  shopping: number;
  shop_id: string | null;
  pos: number;
  deleted: number;
  stamps: string;
};
type ItemRow = {
  id: string;
  list_id: string;
  text: string;
  quantity: number | null;
  unit: string;
  note: string;
  category: CategoryId;
  category_source: CategorySource;
  done: number;
  pos: number;
  deleted: number;
  by_member: string;
  stamps: string;
};

type ChoiceRow = { id: string; category: CategoryId; stamps: string };
/** `stops` is the shop's order as JSON. */
type ShopRow = { id: string; name: string; stops: string; deleted: number; stamps: string };
type PlaceRow = { id: string; aisle: string; stamps: string };

type SqlRow = Record<string, SqlStorageValue>;

/** What a removed person takes with them. */
interface GroupCopy {
  from: string;
  name: string;
  member: MemberRow;
  lists: ListRow[];
  items: ItemRow[];
  choices: ChoiceRow[];
  shops: ShopRow[];
  places: PlaceRow[];
}

type Saved =
  | { k: "list"; row: Stamped<List> }
  | { k: "item"; row: Stamped<Item> }
  | { k: "choice"; row: Stamped<Choice> }
  | { k: "shop"; row: Stamped<Shop> }
  | { k: "place"; row: Stamped<Place> };

/** Every table with a row for each record that is synced. */
const TABLES = ["lists", "items", "choices", "shops", "places"] as const;

/** The shop a place belongs to, which is the first part of its id. */
const PLACE_SHOP = "substr(id, 1, instr(id, '/') - 1)";

const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);

const toList = (r: ListRow): Stamped<List> => ({
  id: r.id,
  name: r.name,
  shopping: r.shopping === 1,
  shopId: r.shop_id,
  pos: r.pos,
  deleted: r.deleted === 1,
  stamps: JSON.parse(r.stamps),
});

const toItem = (r: ItemRow): Stamped<Item> => ({
  id: r.id,
  listId: r.list_id,
  text: r.text,
  quantity: r.quantity,
  unit: r.unit,
  note: r.note,
  category: r.category,
  categorySource: r.category_source,
  done: r.done === 1,
  pos: r.pos,
  deleted: r.deleted === 1,
  by: r.by_member,
  stamps: JSON.parse(r.stamps),
});

const toChoice = (r: ChoiceRow): Stamped<Choice> => ({
  id: r.id,
  category: r.category,
  stamps: JSON.parse(r.stamps),
});

const toShop = (r: ShopRow): Stamped<Shop> => ({
  id: r.id,
  name: r.name,
  order: JSON.parse(r.stops),
  deleted: r.deleted === 1,
  stamps: JSON.parse(r.stamps),
});

const toPlace = (r: PlaceRow): Stamped<Place> => ({
  id: r.id,
  aisle: r.aisle,
  stamps: JSON.parse(r.stamps),
});

function withoutStamps<T extends object>(row: Stamped<T>): T {
  const { stamps: _, ...rest } = row;
  return rest as unknown as T;
}

/** One group of people and the lists they share. Each group has its own small database. */
export class Group extends DurableObject<Env> {
  private readonly sql = this.ctx.storage.sql;
  private readonly recent = new Map<WebSocket, { since: number; count: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answered without waking the group, so idle connections cost nothing.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    // Groups made before there were shops get what is missing the first time they are used again.
    if (this.exists() && !this.hasTable("shops")) {
      ctx.storage.transactionSync(() => {
        this.sql.exec("ALTER TABLE lists ADD COLUMN shop_id TEXT");
        this.createShopTables();
      });
    }
    // The same for groups made before Home Assistant could join.
    if (this.exists() && !this.hasColumn("members", "automatic")) {
      this.sql.exec("ALTER TABLE members ADD COLUMN automatic INTEGER NOT NULL DEFAULT 0");
    }
  }

  // ---- Requests from the worker ----

  async create(name: string, memberName: string): Promise<{ memberId: string; token: string }> {
    this.createTables();
    this.settings = { name, membersCanInvite: false, invite: null };
    this.state = { seq: 0, purgedSeq: 0, rows: 0, day: "", changes: {}, active: {} };
    return this.addMember(memberName, "owner");
  }

  /** Starts this group as someone's private copy of a group they were removed from. */
  async createCopy({ from, name, member, ...tables }: GroupCopy): Promise<void> {
    if (this.exists()) return;
    this.ctx.storage.transactionSync(() => {
      this.createTables();
      const suffix = " (copy)";
      const copyName = name.slice(0, LIMITS.groupName - suffix.length).trim() + suffix;
      this.settings = { name: copyName, membersCanInvite: false, invite: null, copyOf: from };
      // It stays at 0 until the first change, which is how the app knows that a copy is unused.
      const seq = 0;
      this.state = {
        seq,
        purgedSeq: 0,
        rows: TABLES.reduce((sum, table) => sum + tables[table].length, 0),
        day: "",
        changes: {},
        active: { [member.id]: Date.now() },
      };
      this.insert("members", { ...member, role: "owner", joined: Date.now() });
      for (const table of TABLES) {
        for (const row of tables[table]) this.insert(table, { ...row, seq });
      }
    });
  }

  async isMember(token: string): Promise<boolean> {
    return (await this.authenticate(token)) !== null;
  }

  private insert(table: string, row: Record<string, string | number | null>): void {
    const columns = Object.keys(row);
    this.sql.exec(
      `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
      ...Object.values(row),
    );
  }

  private createTables(): void {
    // WITHOUT ROWID keeps each write to one row; a separate primary key index would double it.
    this.sql.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE members (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL,
        token TEXT NOT NULL, joined INTEGER NOT NULL, automatic INTEGER NOT NULL DEFAULT 0
      ) WITHOUT ROWID;
      CREATE TABLE lists (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, shopping INTEGER NOT NULL, pos REAL NOT NULL,
        deleted INTEGER NOT NULL, stamps TEXT NOT NULL, seq INTEGER NOT NULL, shop_id TEXT
      ) WITHOUT ROWID;
      CREATE TABLE items (
        id TEXT PRIMARY KEY, list_id TEXT NOT NULL, text TEXT NOT NULL, quantity REAL,
        unit TEXT NOT NULL, note TEXT NOT NULL, category TEXT NOT NULL,
        category_source TEXT NOT NULL, done INTEGER NOT NULL, pos REAL NOT NULL, deleted INTEGER NOT NULL,
        by_member TEXT NOT NULL, stamps TEXT NOT NULL, seq INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE choices (
        id TEXT PRIMARY KEY, category TEXT NOT NULL, stamps TEXT NOT NULL, seq INTEGER NOT NULL
      ) WITHOUT ROWID;
    `);
    this.createShopTables();
  }

  private createShopTables(): void {
    this.sql.exec(`
      CREATE TABLE shops (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, stops TEXT NOT NULL, deleted INTEGER NOT NULL,
        stamps TEXT NOT NULL, seq INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE places (
        id TEXT PRIMARY KEY, aisle TEXT NOT NULL, stamps TEXT NOT NULL, seq INTEGER NOT NULL
      ) WITHOUT ROWID;
    `);
  }

  async preview(secret: string): Promise<Result<{ name: string; members: number }>> {
    if (!(await this.inviteWorks(secret))) return fail("invite-invalid");
    return ok({ name: this.settings.name, members: this.people().length });
  }

  async join(
    secret: string,
    memberName: string,
    automatic = false,
  ): Promise<Result<{ memberId: string; token: string }>> {
    if (!(await this.inviteWorks(secret))) return fail("invite-invalid");
    if (this.members().length >= LIMITS.membersPerGroup) return fail("group-full");
    const member = await this.addMember(memberName, "member", automatic);
    this.broadcastGroup();
    return ok(member);
  }

  async getInvite(token: string): Promise<Result<Invite>> {
    const me = await this.authenticate(token);
    const settings = me && !me.automatic && this.settings;
    if (!settings || !(me.role === "owner" || settings.membersCanInvite)) return fail("forbidden");
    if (settings.invite && settings.invite.expires > Date.now()) return ok(settings.invite);
    const invite = { secret: randomToken(16), expires: Date.now() + INVITE_LIFETIME };
    this.settings = { ...settings, invite };
    return ok(invite);
  }

  async cancelInvite(token: string): Promise<Result<null>> {
    const me = await this.authenticate(token);
    if (me?.role !== "owner") return fail("forbidden");
    this.settings = { ...this.settings, invite: null };
    return ok(null);
  }

  async updateSettings(
    token: string,
    patch: { name?: string; membersCanInvite?: boolean },
  ): Promise<Result<null>> {
    const me = await this.authenticate(token);
    if (me?.role !== "owner") return fail("forbidden");
    const next = { ...this.settings, ...patch };
    // A link a member made or saw stops working once members may no longer invite.
    if (patch.membersCanInvite === false) next.invite = null;
    this.settings = next;
    this.broadcastGroup();
    return ok(null);
  }

  async renameMe(token: string, name: string): Promise<Result<null>> {
    const me = await this.authenticate(token);
    if (!me) return fail("forbidden");
    this.sql.exec("UPDATE members SET name = ? WHERE id = ?", name, me.id);
    this.broadcastGroup();
    return ok(null);
  }

  async exportMe(token: string): Promise<Result<MemberData>> {
    const me = await this.authenticate(token);
    if (!me) return fail("forbidden");
    const { active, changes, day } = this.state;
    return ok({
      joined: me.joined,
      lastActive: active[me.id] ?? null,
      changesToday: day === utcDay(Date.now()) ? (changes[me.id] ?? 0) : 0,
    });
  }

  async promote(token: string, memberId: string): Promise<Result<null>> {
    const me = await this.authenticate(token);
    if (me?.role !== "owner") return fail("forbidden");
    const target = this.member(memberId);
    if (!target) return fail("not-found");
    if (target.automatic) return fail("bad-request");
    this.sql.exec("UPDATE members SET role = 'owner' WHERE id = ?", memberId);
    this.settleTakeover();
    this.broadcastGroup();
    return ok(null);
  }

  /** Asks to become an owner too. Works only while every owner is away. */
  async askToTakeOver(token: string): Promise<Result<null>> {
    const me = await this.authenticate(token);
    if (me?.role !== "member" || me.automatic) return fail("forbidden");
    if (!this.ownersAway()) return fail("owner-active");
    const settings = this.settings;
    // One request at a time. Everyone sees the one that is already there.
    if (settings.takeover) return ok(null);
    this.settings = { ...settings, takeover: { by: me.id, at: Date.now() + TAKEOVER_NOTICE } };
    this.broadcastGroup();
    return ok(null);
  }

  /** An owner declines a request to take over, or the member who asked withdraws it. */
  async stopTakeover(token: string): Promise<Result<null>> {
    const me = await this.authenticate(token);
    if (!me) return fail("forbidden");
    const { takeover, ...settings } = this.settings;
    if (me.role !== "owner" && takeover?.by !== me.id) return fail("forbidden");
    this.settings = settings;
    this.broadcastGroup();
    return ok(null);
  }

  /**
   * Leaves the group, or removes someone else from it. Someone who is removed gets a private copy of
   * the lists. Someone who leaves chose to, and doesn't.
   */
  async removeMember(token: string, memberId: string): Promise<Result<null>> {
    const me = await this.authenticate(token);
    if (!me) return fail("forbidden");
    const target = this.member(memberId);
    if (!target) return fail("not-found");
    // Owners can't remove each other, so nobody can be pushed out of a list they own.
    if (target.id !== me.id && (me.role !== "owner" || target.role === "owner")) {
      return fail("forbidden");
    }
    if (target.id !== me.id) {
      try {
        if (!target.automatic) await this.copyListsFor(target);
      } catch (error) {
        // Removing someone has to work even when the copy doesn't.
        recordError(this.env, "Copying lists for a removed member", error);
      }
      // Things may have changed while the copy was made.
      if (!this.exists() || this.member(me.id)?.role !== "owner") return fail("forbidden");
      const now = this.member(target.id);
      if (!now) return ok(null);
      if (now.role === "owner") return fail("forbidden");
    }

    const remaining = this.people().filter((m) => m.id !== target.id);
    if (remaining.length === 0) {
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
    } else {
      this.ctx.storage.transactionSync(() => {
        this.sql.exec("DELETE FROM members WHERE id = ?", target.id);
        const state = this.state;
        if (!remaining.some((m) => m.role === "owner")) {
          const cutoff = Date.now() - INACTIVE_AFTER;
          const heir = remaining.find((m) => (state.active[m.id] ?? 0) > cutoff) ?? remaining[0]!;
          this.sql.exec("UPDATE members SET role = 'owner' WHERE id = ?", heir.id);
        }
        delete state.active[target.id];
        delete state.changes[target.id];
        this.state = state;
        // They may have seen the current link, which would let them straight back in.
        this.settings = { ...this.settings, invite: null };
        this.settleTakeover();
      });
    }
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.deserializeAttachment() === target.id) ws.close(CLOSE.removed, "removed");
      // Nobody else is left but Home Assistant, which has nothing to show any more.
      else if (remaining.length === 0) ws.close(CLOSE.noGroup, "deleted");
    }
    if (remaining.length > 0) this.broadcastGroup();
    return ok(null);
  }

  private async copyListsFor(member: MemberRow): Promise<void> {
    const lists = this.sql.exec<ListRow>("SELECT * FROM lists WHERE deleted = 0").toArray();
    if (lists.length === 0) return;
    const state = this.state;
    const day = utcDay(Date.now());
    const count = state.copies?.day === day ? state.copies.count : 0;
    if (count >= LIMITS.copiesPerGroupPerDay) return;
    this.state = { ...state, copies: { day, count: count + 1 } };

    const from = this.ctx.id.toString();
    await copyFor(this.env, from, member.id).createCopy({
      from,
      name: this.settings.name,
      member,
      lists,
      items: this.sql
        .exec<ItemRow>(
          `SELECT * FROM items
           WHERE deleted = 0 AND list_id IN (SELECT id FROM lists WHERE deleted = 0)`,
        )
        .toArray(),
      choices: this.sql.exec<ChoiceRow>("SELECT * FROM choices").toArray(),
      shops: this.sql.exec<ShopRow>("SELECT * FROM shops WHERE deleted = 0").toArray(),
      places: this.sql
        .exec<PlaceRow>(
          `SELECT * FROM places
           WHERE aisle <> '' AND ${PLACE_SHOP} IN (SELECT id FROM shops WHERE deleted = 0)`,
        )
        .toArray(),
    });
  }

  /**
   * Checks a membership that someone wants to keep in their account. If the account already has
   * another one here, such as from a second device that joined by link, the two become one person.
   * Says which token to use from now on, or null if neither works.
   */
  async claim(offered: string, stored: string | null): Promise<"offered" | "stored" | null> {
    const kept = stored ? await this.authenticate(stored) : null;
    const offering = await this.authenticate(offered);
    // Home Assistant's membership is its own, and never becomes a person's.
    const extra = offering?.automatic ? null : offering;
    // Read again, because they may have been removed while the other token was checked.
    const keep = kept && this.exists() ? this.member(kept.id) : undefined;
    if (!keep) return extra ? "offered" : null;
    if (!extra || extra.id === keep.id) return "stored";

    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        "UPDATE members SET role = ?, joined = ? WHERE id = ?",
        extra.role === "owner" ? "owner" : keep.role,
        Math.min(extra.joined, keep.joined),
        keep.id,
      );
      this.sql.exec("DELETE FROM members WHERE id = ?", extra.id);
      const state = this.state;
      state.active[keep.id] = Math.max(state.active[keep.id] ?? 0, state.active[extra.id] ?? 0);
      delete state.active[extra.id];
      delete state.changes[extra.id];
      this.state = state;
      const { takeover } = this.settings;
      if (takeover?.by === extra.id) {
        this.settings = { ...this.settings, takeover: { ...takeover, by: keep.id } };
      }
      this.settleTakeover();
    });
    // Not "removed", which would make the device delete its lists. It reconnects as the kept member.
    for (const ws of this.ctx.getWebSockets(extra.id)) ws.close(1012, "merged");
    this.broadcastGroup();
    return "stored";
  }

  // ---- Live connections ----

  override async fetch(request: Request): Promise<Response> {
    const offered = (request.headers.get("Sec-WebSocket-Protocol") ?? "").split(/\s*,\s*/);
    if (request.headers.get("Upgrade") !== "websocket" || !offered.includes(WS_PROTOCOL)) {
      return new Response("Expected a WebSocket", { status: 426 });
    }
    const { 0: client, 1: server } = new WebSocketPair();
    const response = new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": WS_PROTOCOL },
    });

    // Browsers hide the HTTP status of a refused WebSocket, so refusals are sent as close codes.
    const refuse = (code: number, reason: string) => {
      server.accept();
      server.close(code, reason);
      return response;
    };
    if (!this.exists()) {
      record(this.env, { kind: "refused", reason: "no-group" });
      return refuse(CLOSE.noGroup, "no such group");
    }
    const token = offered.find((p) => p.startsWith(WS_TOKEN_PREFIX))?.slice(WS_TOKEN_PREFIX.length);
    const me = await this.authenticate(token ?? "");
    if (!me) {
      record(this.env, { kind: "refused", reason: "not-member" });
      return refuse(CLOSE.removed, "not a member");
    }

    const open = this.ctx.getWebSockets(me.id);
    if (open.length >= LIMITS.connectionsPerMember) open[0]!.close(1013, "too many connections");

    this.ctx.acceptWebSocket(server, [me.id]);
    server.serializeAttachment(me.id);

    const url = new URL(request.url);
    // An automatic client, such as Home Assistant, is connected all the time. Only a person opening
    // the app counts as activity, and once a day is enough to record it.
    if (!me.automatic && url.searchParams.get("client") !== "automatic") {
      const state = this.state;
      const now = Date.now();
      if (utcDay(state.active[me.id] ?? 0) !== utcDay(now)) {
        state.active[me.id] = now;
        this.state = state;
        record(this.env, { kind: "visit" });
      }
    }
    this.send(server, this.hello(me.id, Number(url.searchParams.get("since") ?? -1)));
    return response;
  }

  override async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    try {
      await this.receive(ws, data);
    } catch (error) {
      recordError(this.env, "Saving changes", error);
      throw error;
    }
  }

  private async receive(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    const now = Date.now();
    const seen = this.recent.get(ws);
    const window = seen && now - seen.since < 10_000 ? seen : { since: now, count: 0 };
    window.count++;
    this.recent.set(ws, window);
    if (window.count > LIMITS.messagesPerTenSeconds) {
      record(this.env, { kind: "refused", reason: "too-fast" });
      return ws.close(CLOSE.tooFast, "too fast");
    }

    const memberId = ws.deserializeAttachment() as string;
    const me = this.exists() ? this.member(memberId) : undefined;
    if (!me) return ws.close(CLOSE.removed, "removed");
    const msg = typeof data === "string" ? parseMessage(data) : null;
    if (!msg) {
      record(this.env, { kind: "refused", reason: "bad-message" });
      return ws.close(1008, "invalid message");
    }

    const state = this.state;
    if (state.day !== utcDay(now)) {
      state.day = utcDay(now);
      state.changes = {};
    }
    const used = state.changes[memberId] ?? 0;
    if (used + msg.ops.length > LIMITS.changesPerMemberPerDay) {
      record(this.env, { kind: "push", outcome: "held", changes: msg.ops.length });
      return this.send(ws, { t: "pace", id: msg.id, pace: holdUntilReset(now) });
    }

    // By id, so that several changes to one record are sent once.
    const changed = {
      list: new Map<string, List>(),
      item: new Map<string, Item>(),
      choice: new Map<string, Choice>(),
      shop: new Map<string, Shop>(),
      place: new Map<string, Place>(),
    };
    const rejected: { index: number; reason: RejectReason }[] = [];
    let deleted = false;
    let saved = 0;
    this.ctx.storage.transactionSync(() => {
      msg.ops.forEach((op, index) => {
        if (!isOp(op)) {
          rejected.push({ index, reason: "invalid" });
          return;
        }
        // Corrects for a device whose clock is wrong, and never accepts a time in the future.
        const at = Math.min(now, Math.round(op.at + (now - msg.now)));
        const outcome = this.applyOp(op, at, memberId, state);
        if (typeof outcome === "string") {
          rejected.push({ index, reason: outcome });
          return;
        }
        if (!outcome) return;
        saved++;
        deleted ||= "deleted" in outcome.row && outcome.row.deleted;
        (changed[outcome.k] as Map<string, unknown>).set(
          outcome.row.id,
          withoutStamps<object>(outcome.row),
        );
      });
      if (saved > 0) {
        state.changes[memberId] = used + msg.ops.length;
        if (!me.automatic) state.active[memberId] = now;
        this.state = state;
      }
    });

    if (deleted && (await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(now + DELETED_LIFETIME);
    }
    if (saved > 0) {
      this.broadcast({
        t: "changes",
        seq: state.seq,
        lists: [...changed.list.values()],
        items: [...changed.item.values()],
        choices: [...changed.choice.values()],
        shops: [...changed.shop.values()],
        places: [...changed.place.values()],
      });
    }
    record(this.env, {
      kind: "push",
      outcome: rejected[0]?.reason ?? "ok",
      changes: msg.ops.length,
    });
    this.send(ws, { t: "ack", id: msg.id, ...(rejected.length > 0 && { rejected }) });
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    this.recent.delete(ws);
    // Without an answer, some clients wait for one before they consider the connection closed.
    ws.close();
  }

  /** Permanently removes what was deleted long enough ago. */
  override async alarm(): Promise<void> {
    try {
      await this.clearDeleted();
    } catch (error) {
      recordError(this.env, "Clearing out deleted items", error);
      throw error;
    }
  }

  private async clearDeleted(): Promise<void> {
    if (!this.exists()) return;
    const cutoff = Date.now() - DELETED_LIFETIME;
    const old = "deleted = 1 AND json_extract(stamps, '$.deleted') <= ?";
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(`DELETE FROM items WHERE ${old}`, cutoff);
      this.sql.exec(
        `DELETE FROM items WHERE list_id IN (SELECT id FROM lists WHERE ${old})`,
        cutoff,
      );
      this.sql.exec(`DELETE FROM lists WHERE ${old}`, cutoff);
      this.sql.exec(
        `DELETE FROM places WHERE ${PLACE_SHOP} IN (SELECT id FROM shops WHERE ${old})
           OR (aisle = '' AND json_extract(stamps, '$.aisle') <= ?)`,
        cutoff,
        cutoff,
      );
      this.sql.exec(`DELETE FROM shops WHERE ${old}`, cutoff);
      const count = (table: string) =>
        this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).one().n;
      const state = this.state;
      state.rows = TABLES.reduce((sum, table) => sum + count(table), 0);
      state.purgedSeq = state.seq;
      this.state = state;
    });
    const next = this.sql
      .exec<{ at: number | null }>(
        `SELECT MIN(json_extract(stamps, '$.deleted')) AS at FROM (
           SELECT stamps FROM lists WHERE deleted = 1
           UNION ALL SELECT stamps FROM items WHERE deleted = 1
           UNION ALL SELECT stamps FROM shops WHERE deleted = 1
         )`,
      )
      .one().at;
    if (next !== null) {
      // At most once a day, so that steady use doesn't mean an alarm for every deleted item.
      const tomorrow = Date.now() + 24 * 60 * 60 * 1000;
      await this.ctx.storage.setAlarm(Math.max(next + DELETED_LIFETIME, tomorrow));
    }
  }

  // ---- Helpers ----

  /** Saves one change and updates `state` to match. Returns null when it changes nothing. */
  private applyOp(
    op: Op,
    at: number,
    memberId: string,
    state: State,
  ): Saved | RejectReason | null {
    if (op.k === "choice") {
      const [found] = this.sql.exec<ChoiceRow>("SELECT * FROM choices WHERE id = ?", op.id);
      const row = mergeChoice(found && toChoice(found), op, at);
      if (!row) return null;
      if (!found && ++state.rows > LIMITS.rowsPerGroup) return state.rows--, "full";
      this.sql.exec(
        "INSERT OR REPLACE INTO choices (id, category, stamps, seq) VALUES (?, ?, ?, ?)",
        row.id,
        row.category,
        JSON.stringify(row.stamps),
        ++state.seq,
      );
      return { k: "choice", row };
    }

    if (op.k === "shop") {
      const [found] = this.sql.exec<ShopRow>("SELECT * FROM shops WHERE id = ?", op.id);
      const row = mergeShop(found && toShop(found), op, at);
      if (!row) return null;
      if (!found && ++state.rows > LIMITS.rowsPerGroup) return state.rows--, "full";
      this.sql.exec(
        `INSERT OR REPLACE INTO shops (id, name, stops, deleted, stamps, seq)
         VALUES (?, ?, ?, ?, ?, ?)`,
        row.id,
        row.name,
        JSON.stringify(row.order),
        row.deleted ? 1 : 0,
        JSON.stringify(row.stamps),
        ++state.seq,
      );
      return { k: "shop", row };
    }

    if (op.k === "place") {
      const [found] = this.sql.exec<PlaceRow>("SELECT * FROM places WHERE id = ?", op.id);
      const row = mergePlace(found && toPlace(found), op, at);
      if (!row) return null;
      if (!found) {
        const shopId = op.id.split("/")[0]!;
        if (this.sql.exec("SELECT 1 FROM shops WHERE id = ?", shopId).toArray().length === 0) {
          return "invalid";
        }
        if (++state.rows > LIMITS.rowsPerGroup) return state.rows--, "full";
      }
      this.sql.exec(
        "INSERT OR REPLACE INTO places (id, aisle, stamps, seq) VALUES (?, ?, ?, ?)",
        row.id,
        row.aisle,
        JSON.stringify(row.stamps),
        ++state.seq,
      );
      return { k: "place", row };
    }

    if (op.k === "list") {
      const [found] = this.sql.exec<ListRow>("SELECT * FROM lists WHERE id = ?", op.id);
      const row = mergeList(found && toList(found), op, at);
      if (!row) return null;
      if (!found && ++state.rows > LIMITS.rowsPerGroup) return state.rows--, "full";
      this.sql.exec(
        `INSERT OR REPLACE INTO lists (id, name, shopping, shop_id, pos, deleted, stamps, seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        row.id,
        row.name,
        row.shopping ? 1 : 0,
        row.shopId,
        row.pos,
        row.deleted ? 1 : 0,
        JSON.stringify(row.stamps),
        ++state.seq,
      );
      return { k: "list", row };
    }

    let [found] = this.sql.exec<ItemRow>("SELECT * FROM items WHERE id = ?", op.id);
    let change = this.readItem(op, found);
    if (!found && op.typed !== undefined && !op.done) {
      const done = this.sql
        .exec<ItemRow>(
          "SELECT * FROM items WHERE list_id = ? AND done = 1 AND deleted = 0",
          op.listId ?? "",
        )
        .toArray()
        .map((row) => ({ ...toItem(row), row }));
      found = findDone(done, change.text ?? "")?.row;
      if (found) {
        // It comes back under its own id, with the new amount. Its name and note stay.
        const { text: _, note, ...rest } = change;
        change = { ...rest, id: found.id, done: false, ...(note && { note }) };
      }
    }
    const row = mergeItem(found && toItem(found), change, at, memberId);
    if (!row) return null;
    if (!found) {
      if (this.sql.exec("SELECT 1 FROM lists WHERE id = ?", row.listId).toArray().length === 0) {
        return "invalid";
      }
      if (++state.rows > LIMITS.rowsPerGroup) return state.rows--, "full";
    }
    this.sql.exec(
      `INSERT OR REPLACE INTO items
         (id, list_id, text, quantity, unit, note, category, category_source, done, pos, deleted,
          by_member, stamps, seq)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      row.id,
      row.listId,
      row.text,
      row.quantity,
      row.unit,
      row.note,
      row.category,
      row.categorySource,
      row.done ? 1 : 0,
      row.pos,
      row.deleted ? 1 : 0,
      row.by,
      JSON.stringify(row.stamps),
      ++state.seq,
    );
    return { k: "item", row };
  }

  /** Works out what is missing from a change that only says what someone typed. */
  private readItem({ typed, ...op }: ItemOp, found: ItemRow | undefined): ItemOp {
    if (typed === undefined) return op;
    const listId = found?.list_id ?? op.listId ?? "";
    const [list] = this.sql.exec<ListRow>("SELECT * FROM lists WHERE id = ?", listId);
    // On other lists a number is just part of the text: "2 calls to make".
    if (!list?.shopping) return { ...op, text: typed };
    const amount = readRetyped(typed, found?.unit ?? "");
    const [choice] = this.sql.exec<ChoiceRow>(
      "SELECT * FROM choices WHERE id = ?",
      choiceKey(amount.text),
    );
    const category = choice?.category ?? guessCategory(amount.text);
    return { ...op, ...amount, category, categorySource: "auto" };
  }

  private hello(memberId: string, since: number): ServerMessage {
    const { seq, purgedSeq } = this.state;
    const base = {
      t: "hello" as const,
      you: memberId,
      seq,
      group: this.groupInfo(),
      pace: servicePace(this.env.PACE),
    };
    // Most visits find nothing new, and then no list data needs to be read at all.
    if (since === seq) {
      return { ...base, full: false, lists: [], items: [], choices: [], shops: [], places: [] };
    }

    const full = !(since >= purgedSeq && since < seq);
    const rows = <T extends SqlRow, R extends object>(
      table: (typeof TABLES)[number],
      current: string,
      convert: (row: T) => Stamped<R>,
    ): R[] =>
      this.sql
        .exec<T>(
          `SELECT * FROM ${table} WHERE ${full ? current : "seq > ?"}`,
          ...(full ? [] : [since]),
        )
        .toArray()
        .map((row) => withoutStamps(convert(row)));
    const all: Rows = {
      lists: rows("lists", "deleted = 0", toList),
      items: rows("items", "deleted = 0", toItem),
      choices: rows("choices", "1", toChoice),
      shops: rows("shops", "deleted = 0", toShop),
      places: rows("places", "aisle <> ''", toPlace),
    };
    return { ...base, full, ...all };
  }

  private async addMember(
    name: string,
    role: Role,
    automatic = false,
  ): Promise<{ memberId: string; token: string }> {
    const memberId = randomToken(9);
    const secret = randomToken(24);
    this.sql.exec(
      "INSERT INTO members (id, name, role, token, joined, automatic) VALUES (?, ?, ?, ?, ?, ?)",
      memberId,
      name,
      role,
      await sha256(secret),
      Date.now(),
      automatic ? 1 : 0,
    );
    if (!automatic) {
      const state = this.state;
      state.active[memberId] = Date.now();
      this.state = state;
    }
    return { memberId, token: `${memberId}.${secret}` };
  }

  private async authenticate(token: string): Promise<MemberRow | null> {
    const [id, secret] = token.split(".");
    if (!id || !secret || !this.exists()) return null;
    const hash = await sha256(secret);
    // Read after waiting, so that someone removed in the meantime is not let through.
    if (!this.exists() || this.member(id)?.token !== hash) return null;
    this.settleTakeover();
    return this.member(id) ?? null;
  }

  private async inviteWorks(secret: string): Promise<boolean> {
    if (!this.exists()) return false;
    const matches = await sameSecret(secret, this.settings.invite?.secret ?? "");
    const invite = this.exists() ? this.settings.invite : null;
    return matches && invite !== null && invite.expires > Date.now();
  }

  private exists(): boolean {
    return this.hasTable("meta");
  }

  private hasTable(name: string): boolean {
    return (
      this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", name).toArray()
        .length > 0
    );
  }

  private hasColumn(table: string, name: string): boolean {
    return (
      this.sql.exec("SELECT 1 FROM pragma_table_info(?) WHERE name = ?", table, name).toArray()
        .length > 0
    );
  }

  private member(id: string): MemberRow | undefined {
    return this.sql.exec<MemberRow>("SELECT * FROM members WHERE id = ?", id).toArray()[0];
  }

  private members(): MemberRow[] {
    return this.sql.exec<MemberRow>("SELECT * FROM members ORDER BY joined, id").toArray();
  }

  /** The members who are people, which leaves out Home Assistant. */
  private people(): MemberRow[] {
    return this.members().filter((m) => !m.automatic);
  }

  private ownersAway(): boolean {
    const { active } = this.state;
    const cutoff = Date.now() - INACTIVE_AFTER;
    return this.members().every((m) => m.role !== "owner" || (active[m.id] ?? m.joined) <= cutoff);
  }

  /**
   * Finishes a request to take over that nobody declined in time, and drops one whose member left
   * or is an owner by now. Runs when someone uses the group, so waiting needs no alarm.
   */
  private settleTakeover(): void {
    const { takeover, ...settings } = this.settings;
    if (!takeover) return;
    const waiting = this.member(takeover.by)?.role === "member";
    if (waiting && takeover.at > Date.now()) return;
    if (waiting) this.sql.exec("UPDATE members SET role = 'owner' WHERE id = ?", takeover.by);
    this.settings = settings;
    this.broadcastGroup();
  }

  private groupInfo(): GroupInfo {
    const { name, membersCanInvite, copyOf, takeover } = this.settings;
    const members = this.members().map(({ id, name, role, automatic }) => ({
      id,
      name,
      role,
      ...(automatic && { automatic: true as const }),
    }));
    return {
      name,
      membersCanInvite,
      members,
      ...(copyOf && { copyOf }),
      ...(this.ownersAway() && { ownersAway: true }),
      ...(takeover && { takeover }),
    };
  }

  private get settings(): Settings {
    return this.readMeta("settings");
  }

  private set settings(value: Settings) {
    this.writeMeta("settings", value);
  }

  private get state(): State {
    return this.readMeta("state");
  }

  private set state(value: State) {
    this.writeMeta("state", value);
  }

  private readMeta<T>(key: string): T {
    return JSON.parse(
      this.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key).one().value,
    );
  }

  private writeMeta(key: string, value: unknown): void {
    this.sql.exec(
      "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
      key,
      JSON.stringify(value),
    );
  }

  private broadcastGroup(): void {
    this.broadcast({ t: "group", group: this.groupInfo() });
  }

  private broadcast(message: ServerMessage): void {
    for (const ws of this.ctx.getWebSockets()) this.send(ws, message);
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // Already closing. The device catches up when it reconnects.
    }
  }
}
