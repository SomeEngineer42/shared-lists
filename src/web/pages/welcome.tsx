import { useState } from "preact/hooks";
import { LIMITS } from "../../shared/limits";
import { api } from "../api";
import { ErrorText, useRequest } from "../parts";
import { go, links } from "../router";
import { storage } from "../storage";
import { addList, store } from "../store";

/** Creates a group. Also used by the home page to add another one. */
export function NewGroupForm({ starterLists = false }: { starterLists?: boolean }) {
  const [name, setName] = useState(storage.myName());
  const [groupName, setGroupName] = useState(starterLists ? "Home" : "");
  const { busy, error, run } = useRequest();
  return (
    <form
      class="stack"
      onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          const credentials = await api.createGroup(groupName.trim(), name.trim());
          storage.setMyName(name.trim());
          const group = store.addGroup(credentials);
          if (starterLists) {
            addList(group, "Shopping");
            addList(group, "To-do", false);
          }
          go(links.home);
        });
      }}
    >
      <label>
        Your name
        <input
          value={name}
          maxLength={LIMITS.memberName}
          onInput={(event) => setName(event.currentTarget.value)}
          autocomplete="given-name"
          required
        />
        <small>Shown to the people you share with.</small>
      </label>
      <label>
        Group name
        <input
          value={groupName}
          maxLength={LIMITS.groupName}
          onInput={(event) => setGroupName(event.currentTarget.value)}
          placeholder="Cabin trip"
          autocomplete="off"
          required
        />
        <small>Everyone you invite to a group sees all the lists in it.</small>
      </label>
      <ErrorText>{error}</ErrorText>
      <button class="button" disabled={busy || !name.trim() || !groupName.trim()}>
        {starterLists ? "Start my lists" : "Create group"}
      </button>
    </form>
  );
}

export function WelcomePage() {
  return (
    <main class="page welcome">
      <h1>Lists you can share</h1>
      <p>
        Make a shopping list, invite the people you live with, and everyone sees changes as they
        happen. It’s free, has no ads, and works without a signal.
      </p>
      <NewGroupForm starterLists />
      <p class="quiet">Been invited? Open the link you were sent.</p>
    </main>
  );
}
