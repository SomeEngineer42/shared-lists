import { useState } from "preact/hooks";
import { Dialog, ErrorText, GoogleButton, Icon, useRequest } from "../parts";
import { go, links } from "../router";
import { store, useStore } from "../store";

export function AccountPage() {
  const { account, google, groups } = useStore();
  const [signingOut, setSigningOut] = useState(false);
  return (
    <main class="page">
      <nav class="top">
        <a href={links.home} class="icon-button" aria-label="My lists">
          <Icon name="back" />
        </a>
      </nav>
      {account ? (
        <>
          <h1>Account</h1>
          <p>
            {account.name}
            <br />
            <span class="quiet">{account.email}</span>
          </p>
          <p>Sign in with Google on another phone or computer to see the same lists there.</p>
          <button type="button" class="button secondary" onClick={() => setSigningOut(true)}>
            Sign out
          </button>
        </>
      ) : (
        <>
          <h1>Sign in</h1>
          <p>
            {groups.length > 0
              ? "Your lists are only on this device now. Sign in to keep them if you lose it, and to see them on your other devices. Nothing changes for the people you share with."
              : "Sign in to see your lists on all your devices."}
          </p>
          {google ? <GoogleButton /> : google === false && <p>Signing in isn’t available right now.</p>}
          <p class="quiet">
            We store your name, your email address and which groups you’re in. The people you share
            with don’t see your email address.
          </p>
        </>
      )}
      {signingOut && <SignOutDialog onClose={() => setSigningOut(false)} />}
    </main>
  );
}

function SignOutDialog({ onClose }: { onClose: () => void }) {
  const { groups } = useStore();
  const { busy, error, run } = useRequest();
  const unsent = groups.reduce((sum, g) => sum + g.unsent, 0);
  return (
    <Dialog title="Sign out?" onClose={onClose}>
      <p>Your lists are removed from this device. They come back when you sign in again.</p>
      {unsent > 0 && (
        <p class="error">
          {unsent === 1 ? "1 change hasn’t" : `${unsent} changes haven’t`} synced yet and will be
          lost.
        </p>
      )}
      <div class="actions">
        <button type="button" class="button secondary" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          class="button danger"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await store.signOut();
              go(links.home, { replace: true });
            })
          }
        >
          Sign out
        </button>
      </div>
      <ErrorText>{error}</ErrorText>
    </Dialog>
  );
}
