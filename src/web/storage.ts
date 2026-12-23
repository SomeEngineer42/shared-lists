import type { CategoryId } from "../shared/categories";
import type { Credentials, GroupInfo, Item, LeftGroup, List, Op, Shop } from "../shared/protocol";

/** What the server last told this device about a group. */
export interface Snapshot {
  seq: number;
  you: string;
  group: GroupInfo;
  lists: Record<string, List>;
  items: Record<string, Item>;
  /** Categories people picked, by choiceKey of the item name. */
  choices: Record<string, CategoryId>;
  /** Missing in a copy saved by a version of the app that dropped them, which is then incomplete. */
  shops?: Record<string, Shop>;
  /** Aisles by place id. */
  places?: Record<string, string>;
}

/** A group on this device. */
export interface StoredGroup extends Credentials {
  /** The account has it too. If it later disappears there, the person left it on another device. */
  inAccount?: boolean;
}

export interface StoredAccount {
  name: string;
  email: string;
}

const GROUPS = "groups";
const ACCOUNT = "account";
const LEFT = "left-groups";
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
  groups: () => read<StoredGroup[]>(GROUPS) ?? [],
  /** Adds a group, or replaces it where it stands. */
  addGroup(group: StoredGroup) {
    const groups = this.groups();
    const index = groups.findIndex((g) => g.groupId === group.groupId);
    groups.splice(index < 0 ? groups.length : index, 1, group);
    localStorage.setItem(GROUPS, JSON.stringify(groups));
  },
  removeGroup(groupId: string) {
    const others = this.groups().filter((g) => g.groupId !== groupId);
    localStorage.setItem(GROUPS, JSON.stringify(others));
    localStorage.removeItem(snapshotKey(groupId));
    for (const key of this.ops(groupId).keys()) localStorage.removeItem(key);
  },
  /** Puts another group in a group's place, and takes along the changes that weren't sent yet. */
  moveGroup(groupId: string, to: StoredGroup) {
    const groups = this.groups().filter((g) => g.groupId !== to.groupId);
    const index = groups.findIndex((g) => g.groupId === groupId);
    if (index < 0) return;
    for (const [key, op] of this.ops(groupId)) {
      localStorage.setItem(key.replace(opPrefix(groupId), opPrefix(to.groupId)), JSON.stringify(op));
      localStorage.removeItem(key);
    }
    groups[index] = to;
    localStorage.setItem(GROUPS, JSON.stringify(groups));
    localStorage.removeItem(snapshotKey(groupId));
  },

  account: () => read<StoredAccount>(ACCOUNT),
  setAccount: ({ name, email }: StoredAccount) =>
    localStorage.setItem(ACCOUNT, JSON.stringify({ name, email })),
  /** Forgets who was signed in. The groups stay, and belong to this device again. */
  clearAccount() {
    localStorage.removeItem(ACCOUNT);
    localStorage.removeItem(LEFT);
    for (const { inAccount: _, ...group } of this.groups()) this.addGroup(group);
  },

  /** Groups the person left, until the account has heard about it. */
  left: () => read<LeftGroup[]>(LEFT) ?? [],
  setLeft: (left: LeftGroup[]) => localStorage.setItem(LEFT, JSON.stringify(left)),

  /** Forgets everything about the person on this device. */
  clear() {
    for (const { groupId } of this.groups()) this.removeGroup(groupId);
    for (const key of [GROUPS, ACCOUNT, LEFT, NAME]) localStorage.removeItem(key);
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
      if (event.key === null || event.key === GROUPS || event.key === ACCOUNT) return callback({ groups: true });
      const groupId = /^group\/([^/]+)\//.exec(event.key)?.[1];
      if (groupId) callback({ groupId });
    });
  },
};

export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_");
}
