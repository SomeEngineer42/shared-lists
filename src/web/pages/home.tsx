import { useState } from "preact/hooks";
import { LIMITS } from "../../shared/limits";
import type { GroupClient } from "../group-client";
import { Dialog, Icon, LineForm, SyncNote } from "../parts";
import { go, links } from "../router";
import { addList, useStore } from "../store";
import { NewGroupForm } from "./welcome";

export function HomePage({ groups }: { groups: GroupClient[] }) {
  const { account, google } = useStore();
  const [creating, setCreating] = useState(false);
  return (
    <main class="page">
      <header class="title">
        <h1>My lists</h1>
        {(account || google !== null) && (
          <a href={links.account}>{google && !account ? "Sign in" : "Account"}</a>
        )}
      </header>
      <SyncNote groups={groups} />
      {groups.map((group) => (
        <GroupSection key={group.id} group={group} />
      ))}
      <button type="button" class="button secondary" onClick={() => setCreating(true)}>
        New group
      </button>
      {!account && (
        <a class="text-button" href={links.account}>
          Download or delete your data
        </a>
      )}
      {creating && (
        <Dialog title="New group" onClose={() => setCreating(false)}>
          <NewGroupForm onDone={() => setCreating(false)} />
        </Dialog>
      )}
    </main>
  );
}

function GroupSection({ group }: { group: GroupClient }) {
  const [adding, setAdding] = useState(false);
  const { lists, items } = group.view;
  const info = group.snapshot?.group;
  const asking = info?.takeover && info.members.find((m) => m.id === info.takeover!.by);
  const people = group.snapshot?.group.members.length ?? 1;
  return (
    <section class="group">
      <header>
        <h2>{group.snapshot?.group.name ?? "Loading…"}</h2>
        <a class="people" href={links.group(group.id)}>
          <Icon name="people" />
          {people > 1 ? `${people} people` : "Share"}
        </a>
      </header>
      {asking && group.me?.role === "owner" && (
        <p>
          <a href={links.group(group.id)}>{asking.name} asked to become an owner</a>
        </p>
      )}
      <ul class="lists">
        {lists.map((list) => {
          const open = items.get(list.id)!.filter((item) => !item.done).length;
          return (
            <li key={list.id}>
              <a href={links.list(group.id, list.id)}>
                <span class="name">{list.name}</span>
                <span class="count" aria-label={`${open} left`}>
                  {open || ""}
                </span>
                <Icon name="chevron" />
              </a>
            </li>
          );
        })}
        <li>
          {adding ? (
            <LineForm
              label="List name"
              button="Add"
              maxLength={LIMITS.listName}
              onSubmit={(name) => go(links.list(group.id, addList(group, name)))}
            />
          ) : (
            <button type="button" class="new-list" onClick={() => setAdding(true)}>
              <Icon name="plus" />
              New list
            </button>
          )}
        </li>
      </ul>
    </section>
  );
}
