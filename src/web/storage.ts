import type { CategoryId } from "../shared/categories";
import type { Credentials, GroupInfo, Item, List, Op } from "../shared/protocol";

/** What the server last told this device about a group. */
export interface Snapshot {
  seq: number;
  you: string;
  group: GroupInfo;
  lists: Record<string, List>;
  items: Record<string, Item>;
  /** Categories people picked, by choiceKey of the item name. */
  choices: Record<string, CategoryId>;
}

const GROUPS = "groups";
const NAME = "my-name";
const snapshotKey = (groupId: string) => `group/${groupId}/copy`;
const opPrefix = (groupId: string) => `group/${groupId}/op/`;

function read<T>(key: string): T | null {
  try {
    const value = localStorage.getItem(key);
    return value === null ? null : (JSON.parse(value) as T);
  } catch {
    return null;
  }
}

export const storage = {
  groups: () => read<Credentials[]>(GROUPS) ?? [],
  addGroup(credentials: Credentials) {
    const others = this.groups().filter((g) => g.groupId !== credentials.groupId);
    localStorage.setItem(GROUPS, JSON.stringify([...others, credentials]));
  },
  removeGroup(groupId: string) {
    const others = this.groups().filter((g) => g.groupId !== groupId);
    localStorage.setItem(GROUPS, JSON.stringify(others));
    localStorage.removeItem(snapshotKey(groupId));
    for (const key of this.ops(groupId).keys()) localStorage.removeItem(key);
  },

  myName: () => read<string>(NAME) ?? "",
  setMyName: (name: string) => localStorage.setItem(NAME, JSON.stringify(name)),

  snapshot: (groupId: string) => read<Snapshot>(snapshotKey(groupId)),
  saveSnapshot(groupId: string, snapshot: Snapshot) {
    try {
      localStorage.setItem(snapshotKey(groupId), JSON.stringify(snapshot));
    } catch {
      // Out of space. The older copy stays, and the next visit fetches what it is missing.
    }
  },

  /**
   * Changes the server hasn't confirmed, oldest first. Each has its own key, so two open tabs can't
   * overwrite each other's changes.
   */
  ops(groupId: string): Map<string, Op> {
    const prefix = opPrefix(groupId);
    const keys = Object.keys(localStorage).filter((key) => key.startsWith(prefix));
    const ops = new Map<string, Op>();
    for (const key of keys.sort()) {
      const op = read<Op>(key);
      if (op) ops.set(key, op);
    }
    return ops;
  },
  /** Throws when the device is out of space, so that the app never pretends a change was kept. */
  addOp(groupId: string, op: Op, order: number): string {
    const time = String(op.at).padStart(15, "0");
    const key = `${opPrefix(groupId)}${time}-${String(order).padStart(6, "0")}-${newId().slice(0, 4)}`;
    localStorage.setItem(key, JSON.stringify(op));
    return key;
  },
  removeOp: (key: string) => localStorage.removeItem(key),

  /** Calls back when another tab changes something. */
  onChange(callback: (what: { groups: true } | { groupId: string }) => void) {
    addEventListener("storage", (event) => {
      if (event.key === null || event.key === GROUPS) return callback({ groups: true });
      const groupId = /^group\/([^/]+)\//.exec(event.key)?.[1];
      if (groupId) callback({ groupId });
    });
  },
};

export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_");
}
