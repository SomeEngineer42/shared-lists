import { useEffect, useState } from "preact/hooks";
import { splitAmount } from "../shared/amounts";
import { choiceKey, guessCategory, type CategoryId } from "../shared/categories";
import type { Credentials, Item, List } from "../shared/protocol";
import { GroupClient } from "./group-client";
import { newId, storage } from "./storage";

export interface Toast {
  text: string;
  undo?: () => void;
}

const REJECTED = {
  invalid: "A change couldn’t be saved, so it was undone.",
  full: "This group is full. Delete some items or lists to make room.",
};

/** Everything the app shows: the groups on this device and a short message. */
class Store {
  groups: GroupClient[] = [];
  toast: Toast | null = null;
  private toastTimer = 0;
  private readonly listeners = new Set<() => void>();

  start(): void {
    this.syncGroups();
    storage.onChange((what) => {
      if ("groups" in what) this.syncGroups();
      else this.group(what.groupId)?.reload();
    });
    const wake = () => {
      if (document.visibilityState === "visible") for (const g of this.groups) g.wake();
    };
    addEventListener("online", wake);
    document.addEventListener("visibilitychange", wake);
    setInterval(() => {
      if (document.visibilityState === "visible") for (const g of this.groups) g.check();
    }, 45_000);
  }

  group(id: string): GroupClient | undefined {
    return this.groups.find((g) => g.id === id);
  }

  addGroup(credentials: Credentials): GroupClient {
    storage.addGroup(credentials);
    this.syncGroups();
    // Asks the browser not to clear the lists when it is short of space.
    void navigator.storage?.persist?.();
    return this.group(credentials.groupId)!;
  }

  forgetGroup(id: string): void {
    storage.removeGroup(id);
    this.syncGroups();
  }

  show(toast: Toast): void {
    clearTimeout(this.toastTimer);
    this.toast = toast;
    this.toastTimer = window.setTimeout(() => this.hideToast(), toast.undo ? 7000 : 5000);
    this.changed();
  }

  hideToast(): void {
    this.toast = null;
    this.changed();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Matches the running groups to the ones stored on this device. */
  private syncGroups(): void {
    const stored = storage.groups();
    const kept = this.groups.filter((g) => stored.some((s) => s.token === g.credentials.token));
    for (const group of this.groups) if (!kept.includes(group)) group.stop();
    this.groups = stored.map(
      (credentials) => kept.find((g) => g.id === credentials.groupId) ?? this.open(credentials),
    );
    this.changed();
  }

  private open(credentials: Credentials): GroupClient {
    const group = new GroupClient(credentials, {
      changed: () => this.changed(),
      removed: (name) => {
        this.forgetGroup(credentials.groupId);
        this.show({ text: `You’re no longer in ${name}, so its lists were removed from this device.` });
      },
      rejected: (reason) => this.show({ text: REJECTED[reason] }),
    });
    group.wake();
    return group;
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}

export const store = new Store();

/** Redraws the component whenever anything in the store changes. */
export function useStore(): Store {
  const [, redraw] = useState(0);
  useEffect(() => store.subscribe(() => redraw((n) => n + 1)), []);
  return store;
}

/** Makes a change, and says so if the device has no room to keep it. */
export function change(group: GroupClient, ...ops: Parameters<GroupClient["change"]>): boolean {
  try {
    group.change(...ops);
    return true;
  } catch {
    store.show({ text: "This device is out of storage, so that change wasn’t saved." });
    return false;
  }
}

const after = (rows: { pos: number }[]) => Math.max(0, ...rows.map((r) => r.pos)) + 1;

export function addList(group: GroupClient, name: string, shopping = true): string {
  const id = newId();
  change(group, { k: "list", id, name, shopping, pos: after(group.view.lists) });
  return id;
}

/** The category this group chose for the item before, or a guess from its name. */
export const categoryFor = (group: GroupClient, text: string): CategoryId =>
  group.view.choices[choiceKey(text)] ?? guessCategory(text);

/** Adds what someone typed. Returns the new item's id, or null if the device couldn't keep it. */
export function addItem(group: GroupClient, list: List, typed: string): string | null {
  const id = newId();
  const pos = after(group.view.items.get(list.id) ?? []);
  const { quantity, unit, ...split } = list.shopping
    ? splitAmount(typed)
    : { text: typed, quantity: null, unit: "" };
  // Phones capitalize the start of a line, which was the amount: "2 lb pasta".
  const text =
    quantity === null ? split.text : split.text.charAt(0).toUpperCase() + split.text.slice(1);
  const saved = change(group, {
    k: "item",
    id,
    listId: list.id,
    text,
    ...(quantity !== null && { quantity }),
    ...(unit && { unit }),
    category: categoryFor(group, text),
    categorySource: "auto",
    pos,
  });
  return saved ? id : null;
}

export function deleteList(group: GroupClient, list: List): void {
  change(group, { k: "list", id: list.id, deleted: true });
  store.show({
    text: `Deleted ${list.name}`,
    undo: () => {
      // Sent in full, because this device may already have dropped its copy.
      change(group, { k: "list", ...list, deleted: false });
    },
  });
}

export function deleteItems(group: GroupClient, items: Item[]): void {
  change(group, ...items.map((item) => ({ k: "item" as const, id: item.id, deleted: true })));
  store.show({
    text: items.length === 1 ? `Deleted ${items[0]!.text}` : `Deleted ${items.length} items`,
    undo: () => {
      change(
        group,
        ...items.map(({ by: _, ...item }) => ({ k: "item" as const, ...item, deleted: false })),
      );
    },
  });
}
