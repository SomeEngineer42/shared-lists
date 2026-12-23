import { useEffect, useState } from "preact/hooks";
import { LIMITS } from "../../shared/limits";
import { api } from "../api";
import { ErrorText, GoogleButton, useRequest } from "../parts";
import { go, links } from "../router";
import { storage } from "../storage";
import { store, useStore } from "../store";

export function JoinPage({ groupId, invite }: { groupId: string; invite: string }) {
  const { account, google } = useStore();
  const [group, setGroup] = useState<{ name: string; members: number } | null>(null);
  const [name, setName] = useState(storage.myName());
  const preview = useRequest();
  const join = useRequest();
  const alreadyIn = store.group(groupId) !== undefined;

  useEffect(() => {
    if (alreadyIn) go(links.home, { replace: true });
    else void preview.run(async () => setGroup(await api.preview(groupId, invite)));
  }, []);

  if (!group) {
    return (
      <main class="page">
        <h1>{preview.error ? "This invite didn’t work" : "Opening your invite…"}</h1>
        <ErrorText>{preview.error}</ErrorText>
        {preview.error && (
          <a class="button secondary" href={links.home}>
            Go to my lists
          </a>
        )}
      </main>
    );
  }
  return (
    <main class="page welcome">
      <h1>Join {group.name}</h1>
      <p>
        You’ll share its lists with {group.members === 1 ? "1 person" : `${group.members} people`}.
        Everyone in the group can see and change them, and can keep a copy.
      </p>
      {google && !account && (
        <>
          <GoogleButton />
          <p class="quiet">Or join without an account, on this device only.</p>
        </>
      )}
      <form
        class="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void join.run(async () => {
            const credentials = await api.join(groupId, invite, name.trim());
            storage.setMyName(name.trim());
            store.addGroup(credentials);
            // If it fails, the copy just stays, and can be deleted by hand.
            void store.dropUnusedCopy(groupId).catch(() => {});
            go(links.home, { replace: true });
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
          <small>Shown to the people in this group.</small>
        </label>
        <ErrorText>{join.error}</ErrorText>
        <button class="button" disabled={join.busy || !name.trim()}>
          Join
        </button>
      </form>
    </main>
  );
}
