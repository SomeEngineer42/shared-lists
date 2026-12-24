import type { CategoryId } from "../shared/categories";
import { LIMITS } from "../shared/limits";
import type { Aisles, Target } from "../shared/layout";
import { mergeItem, mergeList, mergeShop, type Stamped } from "../shared/merge";
import {
  CLOSE,
  WS_PROTOCOL,
  WS_TOKEN_PREFIX,
  type ChoiceOp,
  type Credentials,
  type Item,
  type ItemOp,
  type List,
  type ListOp,
  type Member,
  type Op,
  type Pace,
  type PlaceOp,
  type Rows,
  type ServerMessage,
  type Shop,
  type ShopOp,
} from "../shared/protocol";
import { storage, type Snapshot } from "./storage";

export type Status =
  | "connecting"
  | "live"
  /** No connection. Changes stay on the device and are sent later. */
  | "offline"
  /** The service asked devices to sync only when the app is opened. */
  | "resting"
  /** The server no longer has this group. */
  | "gone";

export interface View {
  lists: List[];
  /** Items by list id, in display order. */
  items: Map<string, Item[]>;
  choices: Record<string, CategoryId>;
  /** By name. */
  shops: Shop[];
  /** Aisles by shop id. */
  aisles: Map<string, Aisles>;
}

export type NewOp =
  | Omit<ListOp, "at">
  | Omit<ItemOp, "at">
  | Omit<ChoiceOp, "at">
  | Omit<ShopOp, "at">
  | Omit<PlaceOp, "at">;

const byPosition = (a: { pos: number; id: string }, b: { pos: number; id: string }) =>
  a.pos - b.pos || (a.id < b.id ? -1 : 1);

/**
 * One group on this device. It keeps the server's last known state and the person's unconfirmed
 * changes apart, and shows the second applied on top of the first.
 */
export class GroupClient {
  status: Status = "connecting";
  /** When a pause ordered by the server ends, or null. */
  heldUntil: number | null = null;
  snapshot: Snapshot | null;

  private ops: Map<string, Op>;
  private opCount = 0;
  private cachedView: View | null = null;
  private pace: Pace = { mode: "live" };

  private ws: WebSocket | null = null;
  private greeted = false;
  private inFlight: { id: number; keys: string[] } | null = null;
  private pushId = 0;
  private failures = 0;
  private heardAt = 0;
  private flushTimer = 0;
  private connectTimer = 0;
  private restTimer = 0;
  private stopped = false;
  private findingCopy = false;

  constructor(
    readonly credentials: Credentials,
    private readonly events: {
      changed: () => void;
      removed: (name: string) => void;
      /**
       * The group is closed to this person. Looks for the copy they may have got, and replaces this
       * group with it. "unknown" means that the service couldn't be asked.
       */
      findCopy: (name: string) => Promise<"found" | "none" | "unknown">;
      /** The server no longer has this group. */
      gone: () => void;
      rejected: (reason: "invalid" | "full") => void;
    },
  ) {
    this.snapshot = storage.snapshot(credentials.groupId);
    this.ops = storage.ops(credentials.groupId);
  }

  get id() {
    return this.credentials.groupId;
  }

  get unsent() {
    return this.ops.size;
  }

  get me() {
    return this.snapshot?.group.members.find((m) => m.id === this.credentials.memberId);
  }

  /** Everyone in the group, without Home Assistant. */
  get people(): Member[] {
    return this.snapshot?.group.members.filter((m) => !m.automatic) ?? [];
  }

  get view(): View {
    return (this.cachedView ??= this.buildView());
  }

  /** Saves a change on the device, shows it, and sends it when possible. */
  change(...ops: NewOp[]): void {
    const at = Date.now();
    for (const op of ops) {
      const full = { ...op, at } as Op;
      this.ops.set(storage.addOp(this.id, full, this.opCount++), full);
    }
    this.changed();
    if (this.status === "resting") this.connect();
    else this.scheduleFlush();
  }

  /** Another tab changed what is stored for this group. */
  reload(): void {
    this.ops = storage.ops(this.id);
    const stored = storage.snapshot(this.id);
    if (stored && stored.seq > (this.snapshot?.seq ?? -1)) this.snapshot = stored;
    this.changed();
  }

  /** Connects, or checks that an existing connection still works. */
  wake(): void {
    if (this.stopped || this.findingCopy || this.status === "gone") return;
    if (!this.ws) {
      this.failures = 0;
      this.connect();
    } else if (this.greeted) {
      this.check();
    }
  }

  /** Closes a connection that has gone quiet without telling the browser. */
  check(): void {
    const ws = this.ws;
    // A socket that is closing reports that by itself.
    if (!ws || !this.greeted || ws.readyState !== WebSocket.OPEN) return;
    const asked = Date.now();
    ws.send("ping");
    setTimeout(() => {
      if (this.ws === ws && this.heardAt < asked) this.disconnected();
    }, 8_000);
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.connectTimer);
    clearTimeout(this.flushTimer);
    clearTimeout(this.restTimer);
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }

  private connect(): void {
    if (this.ws || this.stopped || this.findingCopy) return;
    clearTimeout(this.connectTimer);
    const url = new URL(`/api/groups/${this.id}/sync`, location.href);
    url.protocol = url.protocol.replace("http", "ws");
    // An older version of the app didn't keep shops, so its copy has to be fetched again in full.
    const known = this.snapshot?.shops ? this.snapshot.seq : -1;
    url.searchParams.set("since", String(known));
    const ws = new WebSocket(url, [WS_PROTOCOL, WS_TOKEN_PREFIX + this.credentials.token]);
    this.ws = ws;
    this.greeted = false;
    if (this.status !== "offline") this.setStatus("connecting");
    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      this.heardAt = Date.now();
      if (event.data !== "pong") this.receive(JSON.parse(event.data));
    };
    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      if (event.code === CLOSE.removed || event.code === CLOSE.noGroup) void this.lost(event.code);
      else this.disconnected();
    };
  }

  private async lost(code: number): Promise<void> {
    const name = this.snapshot?.group.name ?? "a group";
    this.ws = null;
    this.greeted = false;
    this.inFlight = null;
    this.findingCopy = true;
    const copy = await this.events.findCopy(name);
    this.findingCopy = false;
    if (this.stopped || copy === "found") return;
    // Tries again later, so that nobody loses their copy to a bad connection.
    if (copy === "unknown") return this.disconnected();
    if (code === CLOSE.noGroup) {
      this.setStatus("gone");
      this.events.gone();
      return;
    }
    this.stop();
    this.events.removed(name);
  }

  private disconnected(): void {
    const ws = this.ws;
    this.ws = null;
    this.greeted = false;
    this.inFlight = null;
    ws?.close();
    this.setStatus("offline");
    // Random delays keep devices from all returning at the same moment after an outage.
    const delay = Math.min(60_000, 1000 * 2 ** this.failures++) * (0.5 + Math.random() / 2);
    this.connectTimer = window.setTimeout(() => this.connect(), delay);
  }

  private receive(msg: ServerMessage): void {
    switch (msg.t) {
      case "hello": {
        const old = msg.full ? null : this.snapshot;
        this.snapshot = {
          seq: msg.seq,
          you: msg.you,
          group: msg.group,
          lists: { ...old?.lists },
          items: { ...old?.items },
          choices: { ...old?.choices },
          shops: { ...old?.shops },
          places: { ...old?.places },
        };
        this.store(msg);
        this.greeted = true;
        this.failures = 0;
        this.follow(msg.pace);
        this.status = "live";
        this.changed();
        this.flush();
        break;
      }
      case "changes":
        if (!this.snapshot) return;
        this.snapshot.seq = msg.seq;
        this.store(msg);
        this.changed();
        break;
      case "group":
        if (!this.snapshot) return;
        this.snapshot.group = msg.group;
        storage.saveSnapshot(this.id, this.snapshot);
        this.changed();
        break;
      case "ack": {
        if (this.inFlight?.id !== msg.id) return;
        for (const key of this.inFlight.keys) {
          this.ops.delete(key);
          storage.removeOp(key);
        }
        this.inFlight = null;
        this.changed();
        if (msg.rejected?.[0]) this.events.rejected(msg.rejected[0].reason);
        this.flush();
        break;
      }
      case "pace":
        if (this.inFlight?.id === msg.id) this.inFlight = null;
        this.follow(msg.pace);
        this.changed();
        this.scheduleFlush();
        break;
    }
  }

  private follow(pace: Pace): void {
    if (pace.mode === "hold") {
      this.heldUntil = pace.until + Math.random() * pace.spread;
    } else {
      this.pace = pace;
    }
  }

  private store({ lists, items, choices, shops, places }: Rows): void {
    const snapshot = this.snapshot!;
    for (const list of lists) {
      if (list.deleted) delete snapshot.lists[list.id];
      else snapshot.lists[list.id] = list;
    }
    for (const item of items) {
      if (item.deleted) delete snapshot.items[item.id];
      else snapshot.items[item.id] = item;
    }
    for (const choice of choices) snapshot.choices[choice.id] = choice.category;
    snapshot.shops ??= {};
    for (const shop of shops) {
      if (shop.deleted) delete snapshot.shops[shop.id];
      else snapshot.shops[shop.id] = shop;
    }
    snapshot.places ??= {};
    for (const { id, aisle } of places) {
      if (aisle) snapshot.places[id] = aisle;
      else delete snapshot.places[id];
    }
    storage.saveSnapshot(this.id, snapshot);
  }

  private scheduleFlush(): void {
    if (this.flushTimer || !this.greeted || this.ops.size === 0) return;
    let delay = this.pace.mode === "batch" ? this.pace.ms : 50;
    if (this.heldUntil !== null) delay = Math.max(delay, this.heldUntil - Date.now());
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = 0;
      this.flush();
    }, Math.min(delay, 2 ** 31 - 1));
  }

  private flush(): void {
    if (!this.greeted || this.inFlight) return;
    if (this.heldUntil !== null) {
      if (Date.now() < this.heldUntil) return this.scheduleFlush();
      this.heldUntil = null;
      this.changed();
    }
    if (this.ops.size === 0) return this.rest();
    clearTimeout(this.restTimer);
    const keys: string[] = [];
    const ops: Op[] = [];
    let length = 0;
    for (const [key, op] of this.ops) {
      length += JSON.stringify(op).length;
      if (ops.length === LIMITS.opsPerPush || length > LIMITS.messageLength / 2) break;
      keys.push(key);
      ops.push(op);
    }
    this.inFlight = { id: ++this.pushId, keys };
    this.ws!.send(JSON.stringify({ t: "push", id: this.pushId, now: Date.now(), ops }));
  }

  /** In "open" mode, hangs up once everything is in sync. */
  private rest(): void {
    clearTimeout(this.restTimer);
    if (this.pace.mode !== "open") return;
    this.restTimer = window.setTimeout(() => {
      const ws = this.ws;
      this.ws = null;
      this.greeted = false;
      ws?.close();
      this.setStatus("resting");
    }, 3_000);
  }

  private buildView(): View {
    const lists: Record<string, List> = { ...this.snapshot?.lists };
    const items: Record<string, Item> = { ...this.snapshot?.items };
    const choices: Record<string, CategoryId> = { ...this.snapshot?.choices };
    const shops: Record<string, Shop> = { ...this.snapshot?.shops };
    const places: Record<string, string> = { ...this.snapshot?.places };
    for (const op of this.ops.values()) {
      if (op.k === "list") {
        const row = mergeList(stamped(lists[op.id]), op, op.at);
        if (row) lists[op.id] = row;
      } else if (op.k === "choice") {
        choices[op.id] = op.category;
      } else if (op.k === "shop") {
        const row = mergeShop(stamped(shops[op.id]), op, op.at);
        if (row) shops[op.id] = row;
      } else if (op.k === "place") {
        places[op.id] = op.aisle;
      } else {
        const row = mergeItem(stamped(items[op.id]), op, op.at, this.credentials.memberId);
        if (row) items[op.id] = row;
      }
    }
    const view: View = {
      lists: Object.values(lists).filter((l) => !l.deleted).sort(byPosition),
      items: new Map(),
      choices,
      shops: Object.values(shops)
        .filter((s) => !s.deleted)
        .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1)),
      aisles: new Map(),
    };
    for (const shop of view.shops) view.aisles.set(shop.id, {});
    for (const [id, aisle] of Object.entries(places)) {
      const slash = id.indexOf("/");
      const aisles = view.aisles.get(id.slice(0, slash));
      if (aisles && aisle) aisles[id.slice(slash + 1) as Target] = aisle;
    }
    for (const list of view.lists) view.items.set(list.id, []);
    for (const item of Object.values(items)) {
      if (!item.deleted) view.items.get(item.listId)?.push(item);
    }
    for (const list of view.items.values()) list.sort(byPosition);
    return view;
  }

  private setStatus(status: Status): void {
    this.status = status;
    this.changed();
  }

  private changed(): void {
    this.cachedView = null;
    this.events.changed();
  }
}

/** Without stamps, an unconfirmed change always shows. The server decides which one really wins. */
function stamped<T extends object>(row: T | undefined): Stamped<T> | undefined {
  return row && { ...row, stamps: {} };
}
