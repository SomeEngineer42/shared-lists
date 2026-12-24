import { useEffect, useState } from "preact/hooks";
import { choiceKey, guessCategory, type CategoryId } from "../shared/categories";
import { cleanAisle, placeId, type Target } from "../shared/layout";
import type { AccountAnswer, Credentials, Item, LeftGroup, List, Shop } from "../shared/protocol";
import { findDone, readTyped } from "../shared/typed";
import { api, RequestError } from "./api";
import { buildExport } from "./export";
import { GroupClient } from "./group-client";
import { go, links } from "./router";
import { newId, storage, type StoredAccount, type StoredGroup } from "./storage";

export interface Toast {
  text: string;
  undo?: () => void;
}

const REJECTED = {
  invalid: "A change couldn’t be saved, so it was undone.",
  full: "This group is full. Delete some items or lists to make room.",
};

/** How often returning to the app checks for groups joined or left on another device. */
const ACCOUNT_CHECK = 5 * 60 * 1000;
/** How long an export waits for the newest version of the lists. */
const EXPORT_WAIT = 10_000;
/** How long to wait before each time the account is asked about a group that no longer exists. */
const GONE_CHECKS = [1_000, 10_000];
const RETURN_TO = "return-to";

const sameGroup = (a: LeftGroup, b: LeftGroup) =>
  a.groupId === b.groupId && a.memberId === b.memberId;

/** Everything the app shows: the account, the groups on this device and a short message. */
class Store {
  groups: GroupClient[] = [];
  account: StoredAccount | null = null;
  /** Whether the service offers Google sign-in. Null until it has answered. */
  google: boolean | null = null;
  /** True from coming back from Google until the person's lists are here. */
  signingIn = false;
  toast: Toast | null = null;
  /** True while leaving every group, so that each one doesn't announce itself. */
  private deleting = false;
  private toastTimer = 0;
  private accountCheckedAt = 0;
  private accountSync: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();

  start(): void {
    this.account = storage.account();
    this.syncGroups();
    void this.finishSignIn();
    storage.onChange((what) => {
      if ("groups" in what) {
        this.account = storage.account();
        this.syncGroups();
      }
      else this.group(what.groupId)?.reload();
    });
    const wake = () => {
      if (document.visibilityState !== "visible") return;
      for (const g of this.groups) g.wake();
      if (this.google === null || Date.now() - this.accountCheckedAt > ACCOUNT_CHECK) {
        void this.syncAccount().catch(() => {});
      }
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
    if (this.account) void this.syncAccount().catch(() => {});
    // Asks the browser not to clear the lists when it is short of space.
    void navigator.storage?.persist?.();
    return this.group(credentials.groupId)!;
  }

  forgetGroup(id: string): void {
    const group = this.group(id);
    storage.removeGroup(id);
    this.syncGroups();
    if (this.account && group) {
      const { groupId, memberId } = group.credentials;
      storage.setLeft([...storage.left(), { groupId, memberId }]);
      void this.syncAccount().catch(() => {});
    }
  }

  /** Replaces a group the person was removed from with the private copy they got. */
  private useCopy({ groupId, memberId }: Credentials, name: string, copy: Credentials): void {
    // Another tab may have done it already.
    if (storage.groups().some((g) => g.groupId === groupId)) {
      if (this.account) storage.setLeft([...storage.left(), { groupId, memberId }]);
      this.moveGroup(groupId, copy);
    }
    this.syncGroups();
    if (this.account) void this.syncAccount().catch(() => {});
    this.show({ text: `You were removed from ${name}. You have your own copy of its lists as they were.` });
  }

  private moveGroup(groupId: string, to: StoredGroup): void {
    storage.moveGroup(groupId, to);
    // Lists have the same ids in the copy, so whatever is open can stay open.
    if (location.pathname.startsWith(links.group(groupId))) {
      go(location.pathname.replace(groupId, to.groupId), { replace: true });
    }
  }

  /**
   * After someone is back in a group, deletes the copy they got when they were removed, unless they
   * have used it.
   */
  async dropUnusedCopy(groupId: string): Promise<void> {
    for (const copy of this.groups) {
      const { snapshot } = copy;
      if (snapshot?.group.copyOf !== groupId) continue;
      if (snapshot.seq > 0 || snapshot.group.members.length > 1 || copy.unsent > 0) continue;
      await api.remove(copy.credentials, copy.credentials.memberId);
      this.forgetGroup(copy.id);
    }
  }

  /** Remembers what was open, because the app starts again after a visit to Google. */
  beforeSignIn(): void {
    sessionStorage.setItem(RETURN_TO, location.pathname + location.hash);
  }

  /** Signs out and removes the account's lists from this device. Throws if it can't be reached. */
  async signOut(): Promise<void> {
    // Makes sure that the account has every group before this device drops them.
    await this.syncAccount();
    await api.signOut();
    for (const group of storage.groups()) if (group.inAccount) storage.removeGroup(group.groupId);
    storage.clearAccount();
    storage.setMyName("");
    this.account = null;
    this.syncGroups();
  }

  /**
   * Brings this device and the account in line. One runs at a time, so that each starts from what
   * the last one stored.
   */
  syncAccount(): Promise<AccountAnswer> {
    const next = this.accountSync.then(async () => {
      const add = storage
        .groups()
        .filter((g) => !g.inAccount)
        .map(({ groupId, memberId, token }) => ({ groupId, memberId, token }));
      const left = storage.left();
      const answer = await api.syncAccount(add, left);
      this.accountCheckedAt = Date.now();
      if (left.length > 0) {
        storage.setLeft(storage.left().filter((l) => !left.some((heard) => sameGroup(l, heard))));
      }
      this.follow(answer);
      return answer;
    });
    this.accountSync = next.catch(() => {});
    return next;
  }

  /** Everything the app holds about the person, as a zip file. Works offline with what is here. */
  async exportData(): Promise<{ file: Blob; complete: boolean }> {
    let complete = true;
    const ask = async <T>(question: Promise<T>): Promise<T | null> => {
      try {
        return await question;
      } catch {
        complete = false;
        return null;
      }
    };
    await ask(this.syncAccount());
    if (!(await this.upToDate())) complete = false;
    const account = this.account && (await ask(api.exportAccount()));
    const groups = await Promise.all(
      this.groups.map(async (group) => ({
        group: group.snapshot?.group ?? null,
        myId: group.credentials.memberId,
        ...group.view,
        server: group.status === "gone" ? null : await ask(api.exportMe(group.credentials)),
      })),
    );
    // Without an answer, at least what this device knows.
    const known = account ?? (this.account && { ...this.account, created: null, sessions: [] });
    const source = { account: known, myName: storage.myName(), groups, complete };
    const file = new Blob([buildExport(source, new Date())], { type: "application/zip" });
    return { file, complete };
  }

  /** Waits until every group has the server's newest version. False if that doesn't work out. */
  private upToDate(): Promise<boolean> {
    return new Promise((resolve) => {
      const finish = (result: boolean) => {
        clearTimeout(timer);
        stop();
        resolve(result);
      };
      const look = () => {
        if (this.groups.some((g) => g.status === "offline")) finish(false);
        else if (this.groups.every((g) => g.status !== "connecting")) finish(true);
      };
      const timer = setTimeout(() => finish(false), EXPORT_WAIT);
      const stop = this.subscribe(look);
      look();
    });
  }

  /**
   * Leaves every group and forgets the person, on the server and here. Deletes the account too if
   * `withAccount` is set. If it fails halfway, trying again finishes it.
   */
  async deleteEverything(withAccount: boolean): Promise<void> {
    this.deleting = true;
    try {
      if (withAccount) {
        // Makes sure that the account has every group before it leaves them all.
        const { deleted } = await this.syncAccount();
        // Already deleted if an earlier try worked but its answer got lost.
        if (!deleted) await api.deleteAccount();
        for (const group of storage.groups()) if (group.inAccount) storage.removeGroup(group.groupId);
      }
      for (const { inAccount: _, ...credentials } of storage.groups()) {
        try {
          await api.remove(credentials, credentials.memberId);
        } catch (error) {
          // No longer in the group, or the group no longer exists.
          const left = error instanceof RequestError && ["forbidden", "not-found"].includes(error.code);
          if (!left) throw error;
          // They may have been removed with a copy that this device hasn't heard about.
          const copy = await api.findCopy(credentials);
          if (copy) await api.remove(copy, copy.memberId);
        }
        storage.removeGroup(credentials.groupId);
      }
      storage.clear();
      this.account = null;
    } finally {
      this.deleting = false;
      this.syncGroups();
      // After a failure, finds out which groups were already left.
      for (const group of this.groups) group.wake();
    }
  }

  private follow({ google, account, deleted }: AccountAnswer): void {
    this.google = google;
    if (deleted && this.account) {
      for (const group of storage.groups()) if (group.inAccount) storage.removeGroup(group.groupId);
      storage.clearAccount();
      storage.setMyName("");
      this.account = null;
      this.syncGroups();
      return this.show({ text: "Your account was deleted, so its lists were removed from this device." });
    }
    if (!account) {
      if (this.account) {
        storage.clearAccount();
        this.account = null;
        this.show({ text: "You’ve been signed out. Your lists are still on this device." });
      }
      return this.changed();
    }

    storage.setAccount(account);
    this.account = storage.account();
    if (!storage.myName()) storage.setMyName(account.name);
    const theirs = new Map(account.groups.map((g) => [g.groupId, g]));
    for (const local of storage.groups()) {
      const known = theirs.get(local.groupId);
      if (known) storage.addGroup({ ...known, inAccount: true });
      else if (local.inAccount) {
        // Another device found the copy first. It opens with the same token.
        const copy = account.groups.find((g) => g.token === local.token);
        if (copy) this.moveGroup(local.groupId, { ...copy, inAccount: true });
        else storage.removeGroup(local.groupId);
      }
      theirs.delete(local.groupId);
    }
    const left = storage.left();
    for (const group of theirs.values()) {
      // Left while the answer was on its way.
      if (left.some((l) => sameGroup(l, group))) continue;
      storage.addGroup({ ...group, inAccount: true });
    }
    this.syncGroups();
  }

  /** Reads how a visit to Google ended, and gets the account's lists. */
  private async finishSignIn(): Promise<void> {
    const outcome = new URLSearchParams(location.search).get("signin");
    if (outcome) {
      go(sessionStorage.getItem(RETURN_TO) ?? links.home, { replace: true });
      sessionStorage.removeItem(RETURN_TO);
    }
    if (outcome === "failed") this.show({ text: "Signing in with Google didn’t work. Try again." });
    this.signingIn = outcome === "ok" || outcome === "new";
    try {
      await this.syncAccount();
      const joining = location.pathname.startsWith("/join");
      if (outcome === "new" && this.account && storage.groups().length === 0 && !joining) {
        await this.startGroup("Home", this.account.name, true);
      }
      if (this.signingIn && location.pathname === links.account) go(links.home, { replace: true });
    } catch (error) {
      // Nobody asked for the check that runs on every start, so it fails silently.
      if (this.signingIn && error instanceof RequestError) this.show({ text: error.message });
    }
    this.signingIn = false;
    // When the service can't be asked, people can still start without an account.
    this.google ??= false;
    this.changed();
  }

  /** Creates a group, and optionally the two lists most people want first. */
  async startGroup(groupName: string, memberName: string, starterLists: boolean): Promise<void> {
    const credentials = await api.createGroup(groupName, memberName);
    storage.setMyName(memberName);
    const group = this.addGroup(credentials);
    if (starterLists) {
      addList(group, "Shopping");
      addList(group, "To-do", false);
    }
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
    const kept = this.groups.filter((g) => stored.some((s) => s.groupId === g.id && s.token === g.credentials.token));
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
      findCopy: async (name) => {
        // Part of leaving every group, which removes this one from the device by itself.
        if (this.deleting) return "found";
        try {
          const copy = await api.findCopy(credentials);
          if (copy) this.useCopy(credentials, name, copy);
          return copy ? "found" : "none";
        } catch {
          return "unknown";
        }
      },
      gone: () => void this.checkGone(credentials.groupId),
      rejected: (reason) => this.show({ text: REJECTED[reason] }),
    });
    group.wake();
    return group;
  }

  /**
   * If the person deleted the group on another device, the account knows, and following it removes the
   * group here too. That device tells the account just after deleting, so this may have to ask twice.
   */
  private async checkGone(groupId: string): Promise<void> {
    for (const delay of GONE_CHECKS) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (!this.account || this.group(groupId)?.status !== "gone") return;
      await this.syncAccount().catch(() => {});
    }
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

/**
 * Adds what someone typed, or brings it back if it is checked off. Returns the item's id, or null if
 * the device couldn't keep it.
 */
export function addItem(group: GroupClient, list: List, typed: string): string | null {
  const items = group.view.items.get(list.id) ?? [];
  const pos = after(items);
  const { text, quantity, unit } = list.shopping
    ? readTyped(typed)
    : { text: typed, quantity: null, unit: "" };
  const done = findDone(items, text);
  if (done) {
    // The amount is the new one. The note may say which kind to get, so it stays.
    const amount = list.shopping ? { quantity, unit } : {};
    return change(group, { k: "item", id: done.id, done: false, pos, ...amount }) ? done.id : null;
  }
  const id = newId();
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

/** Adds a shop and sorts the list by it. Returns its id. */
export function addShop(group: GroupClient, list: List, name: string): string {
  const id = newId();
  change(group, { k: "shop", id, name }, { k: "list", id: list.id, shopId: id });
  return id;
}

export function deleteShop(group: GroupClient, shop: Shop): void {
  change(group, { k: "shop", id: shop.id, deleted: true });
  store.show({
    text: `Deleted ${shop.name}`,
    undo: () => {
      change(group, { k: "shop", ...shop, deleted: false });
    },
  });
}

/** Records the aisle someone typed for a category or an item. Empty clears it. */
export function setAisle(group: GroupClient, shop: Shop, target: Target, typed: string): void {
  const aisles = group.view.aisles.get(shop.id) ?? {};
  const cleaned = cleanAisle(typed);
  // "back wall" and "Back wall" are the same place.
  const others = Object.entries(aisles).filter(([other]) => other !== target);
  const known = others.find(([, a]) => a?.toLowerCase() === cleaned.toLowerCase())?.[1];
  const aisle = known ?? cleaned;
  if (aisle === (aisles[target] ?? "")) return;
  change(group, { k: "place", id: placeId(shop.id, target), aisle });
}
