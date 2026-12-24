import { useState } from "preact/hooks";
import { LIMITS } from "../../shared/limits";
import { ErrorText, GoogleButton, useRequest } from "../parts";
import { go, links } from "../router";
import { storage } from "../storage";
import { store, useStore } from "../store";

/** Creates a group. Also used by the home page to add another one. */
export function NewGroupForm(props: { starterLists?: boolean; onDone?: () => void }) {
  const { starterLists = false, onDone } = props;
  const [name, setName] = useState(storage.myName());
  const [groupName, setGroupName] = useState(starterLists ? "Home" : "");
  const { busy, error, run } = useRequest();
  return (
    <form
      class="stack"
      onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          await store.startGroup(groupName.trim(), name.trim(), starterLists);
          go(links.home);
          onDone?.();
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
  const { account, google } = useStore();
  const [guest, setGuest] = useState(false);
  // Empty until the service says whether it offers Google, so nothing jumps.
  let start = null;
  if (account || guest || google === false) start = <NewGroupForm starterLists />;
  else if (google) {
    start = (
      <div class="stack">
        <GoogleButton />
        <button type="button" class="text-button" onClick={() => setGuest(true)}>
          Start without an account
        </button>
      </div>
    );
  }
  return (
    <main class="page welcome">
      <p class="brand">Listfellow</p>
      <h1>Lists you can share</h1>
      <p>
        Make a shopping list, invite the people you live with, and everyone sees changes as they
        happen. It’s free, has no ads, and works without a signal.
      </p>
      {start}
      {account && (
        <p class="quiet">
          Signed in as {account.email}. <a href={links.account}>Account</a>
        </p>
      )}
      <p class="quiet">Been invited? Open the link you were sent.</p>
    </main>
  );
}
