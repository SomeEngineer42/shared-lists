import * as testing from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import type { Env } from "../../src/server/env";
import { placeId, type Target } from "../../src/shared/layout";
import {
  WS_PROTOCOL,
  WS_TOKEN_PREFIX,
  type Credentials,
  type Invite,
  type Op,
  type ServerMessage,
} from "../../src/shared/protocol";

export const worker = (exports as unknown as { default: Fetcher }).default;

export async function call(
  method: string,
  path: string,
  options: { token?: string; body?: unknown } = {},
): Promise<{ status: number; body: any }> {
  const response = await worker.fetch(`https://lists.test/api/groups${path}`, {
    method,
    headers: options.token ? { Authorization: `Bearer ${options.token}` } : {},
    ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
  });
  return { status: response.status, body: await response.json() };
}

export async function createGroup(name = "Home", memberName = "Ana"): Promise<Credentials> {
  return (await call("POST", "", { body: { name, memberName } })).body;
}

export async function invite(owner: Credentials): Promise<Invite> {
  return (await call("POST", `/${owner.groupId}/invite`, { token: owner.token })).body;
}

export async function join(owner: Credentials, memberName = "Ben"): Promise<Credentials> {
  const { secret } = await invite(owner);
  const body = { invite: secret, memberName };
  return (await call("POST", `/${owner.groupId}/join`, { body })).body;
}

export const stub = ({ groupId }: Credentials) => {
  const { GROUPS } = env as unknown as Env;
  return GROUPS.get(GROUPS.idFromString(groupId));
};

/** Runs inside a group, with access to its private parts. */
export function inside<T>(
  who: Credentials,
  action: (group: any, sql: SqlStorage) => T | Promise<T>,
): Promise<T> {
  // Untyped, because TypeScript can't work out the type for a class with private members.
  return (testing as any).runInDurableObject(stub(who), (group: any, state: DurableObjectState) =>
    action(group, state.storage.sql),
  );
}

type Kind = ServerMessage["t"];
type Message<K extends Kind> = Extract<ServerMessage, { t: K }>;

/** A device that is connected to a group. */
export class Device {
  closed: { code: number } | null = null;
  private readonly inbox: ServerMessage[] = [];
  private waiting: (() => void)[] = [];
  private pushes = 0;

  private constructor(
    private readonly ws: WebSocket,
    readonly who: Credentials,
  ) {
    ws.addEventListener("message", (event) => {
      this.inbox.push(JSON.parse(event.data as string));
      this.notify();
    });
    ws.addEventListener("close", (event) => {
      this.closed = { code: event.code };
      this.notify();
    });
    ws.accept();
  }

  static async connect(who: Credentials, since = -1, query = ""): Promise<Device> {
    const response = await worker.fetch(
      `https://lists.test/api/groups/${who.groupId}/sync?since=${since}${query}`,
      {
        headers: {
          Upgrade: "websocket",
          "Sec-WebSocket-Protocol": `${WS_PROTOCOL}, ${WS_TOKEN_PREFIX}${who.token}`,
        },
      },
    );
    return new Device(response.webSocket!, who);
  }

  /** The next message of a kind, skipping others. */
  async next<K extends Kind>(kind: K): Promise<Message<K>> {
    for (;;) {
      const index = this.inbox.findIndex((m) => m.t === kind);
      if (index >= 0) return this.inbox.splice(0, index + 1).at(-1) as Message<K>;
      if (this.closed) throw new Error(`closed with ${this.closed.code} before "${kind}"`);
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
  }

  async closeCode(): Promise<number> {
    while (!this.closed) await new Promise<void>((resolve) => this.waiting.push(resolve));
    return this.closed.code;
  }

  send(ops: unknown[], clockError = 0): void {
    const now = Date.now() + clockError;
    this.ws.send(JSON.stringify({ t: "push", id: ++this.pushes, now, ops }));
  }

  sendRaw(data: string): void {
    this.ws.send(data);
  }

  /** Sends changes and waits until the server confirms them. */
  async push(...ops: Op[]): Promise<Message<"ack">> {
    this.send(ops);
    return this.next("ack");
  }

  private notify(): void {
    for (const resolve of this.waiting.splice(0)) resolve();
  }
}

let ids = 0;
export const id = (name: string) => `${name}-${String(++ids).padStart(12, "0")}`;

export const listOp = (listId: string, name = "Shopping"): Op => ({
  k: "list",
  id: listId,
  at: Date.now(),
  name,
  pos: 1,
});

export const itemOp = (itemId: string, listId: string, text = "Milk"): Op => ({
  k: "item",
  id: itemId,
  at: Date.now(),
  listId,
  text,
  pos: 1,
});

export const shopOp = (shopId: string, name = "Corner Market"): Op => ({
  k: "shop",
  id: shopId,
  at: Date.now(),
  name,
});

export const placeOp = (shopId: string, target: Target, aisle: string): Op => ({
  k: "place",
  id: placeId(shopId, target),
  at: Date.now(),
  aisle,
});
