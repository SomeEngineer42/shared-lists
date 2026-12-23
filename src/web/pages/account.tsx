import { useEffect, useState } from "preact/hooks";
import { INACTIVE_AFTER } from "../../shared/limits";
import type { GroupClient } from "../group-client";
import { Dialog, ErrorText, GoogleButton, Icon, useRequest } from "../parts";
import { go, links } from "../router";
import { store, useStore } from "../store";

export function AccountPage() {
  const { account, google, groups } = useStore();
  const [signingOut, setSigningOut] = useState(false);
  // What the dialog deletes stays what it said when it opened, even if the session ends meanwhile.
  const [deleting, setDeleting] = useState<"account" | "data" | null>(null);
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
          <h1>{google === false ? "Account" : "Sign in"}</h1>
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
      {(account || groups.length > 0) && (
        <section>
          <h2>Your data</h2>
          <p>
            Download everything the app holds about you. You get a spreadsheet file for each list,
            and one file with all the details.
          </p>
          <DownloadButton />
          <button
            type="button"
            class="button danger"
            onClick={() => setDeleting(account ? "account" : "data")}
          >
            {account ? "Delete my account" : "Delete my data"}
          </button>
        </section>
      )}
      {deleting && <DeleteDialog what={deleting} onClose={() => setDeleting(null)} />}
      {signingOut && <SignOutDialog onClose={() => setSigningOut(false)} />}
    </main>
  );
}

function DownloadButton() {
  const { busy, error, run } = useRequest();
  // Shown here, because a dialog would cover the usual short message.
  const [result, setResult] = useState("");
  const download = async () => {
    setResult("");
    const { file, complete } = await store.exportData();
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file);
    const today = new Date().toLocaleDateString("sv"); // Swedish dates look like 2026-12-31.
    link.download = `shared-lists-${today}.zip`;
    link.click();
    // Safari still reads the file for a moment after the click.
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    setResult(
      complete
        ? "Your data was downloaded."
        : "Downloaded what’s on this device. The service couldn’t be asked for the rest, so try again later for everything.",
    );
  };
  return (
    <>
      <button type="button" class="button secondary" disabled={busy} onClick={() => void run(download)}>
        {busy ? "Getting your data…" : "Download my data"}
      </button>
      {result && (
        <p class="quiet" role="status">
          {result}
        </p>
      )}
      <ErrorText>{error}</ErrorText>
    </>
  );
}

const names = (groups: GroupClient[]) =>
  new Intl.ListFormat("en").format(groups.map((g) => g.snapshot?.group.name ?? "a group"));

function DeleteDialog({ what, onClose }: { what: "account" | "data"; onClose: () => void }) {
  const { groups } = useStore();
  const check = useRequest();
  const { busy, error, run } = useRequest();
  const [checked, setChecked] = useState(false);
  const account = what === "account";
  // Groups joined on another device may not be here yet, and they are deleted or left too.
  useEffect(() => {
    void check.run(async () => {
      if (account) await store.syncAccount();
      setChecked(true);
    });
  }, []);

  const others = (g: GroupClient) =>
    g.snapshot?.group.members.filter((m) => m.id !== g.credentials.memberId) ?? [];
  const alone = groups.filter((g) => others(g).length === 0);
  const shared = groups.filter((g) => others(g).length > 0);
  const handedOver = shared.filter(
    (g) => g.me?.role === "owner" && !others(g).some((m) => m.role === "owner"),
  );
  const loaded = checked && groups.every((g) => g.snapshot || g.status === "gone");
  return (
    <Dialog title={account ? "Delete your account?" : "Delete your data?"} onClose={onClose}>
      {!loaded && !check.error && <p>Checking your groups…</p>}
      {loaded && (
        <>
          <p>
            {account
              ? "This deletes your name, your email address and your sign-ins. "
              : "This removes your lists and your name from this device and from the service. "}
            It can’t be undone.
          </p>
          {alone.length > 0 && (
            <p>
              Only you use <strong>{names(alone)}</strong>, so{" "}
              {alone.length === 1 ? "its lists are" : "their lists are"} deleted for good.
            </p>
          )}
          {shared.length > 0 && (
            <p>
              You share <strong>{names(shared)}</strong>. The lists stay for everyone else, including
              items you added, but without your name. Delete anything you don’t want to leave behind
              first.
            </p>
          )}
          {handedOver.length > 0 && (
            <p>
              You’re the only owner of <strong>{names(handedOver)}</strong>. To choose who takes over,
              make someone an owner first. Otherwise it will be the person who has been there longest
              and used it in the last {INACTIVE_AFTER / (24 * 60 * 60 * 1000)} days.
            </p>
          )}
          <p>You may want to download your data before you do this.</p>
          <DownloadButton />
        </>
      )}
      <div class="actions">
        <button type="button" class="button secondary" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          class="button danger"
          disabled={busy || !loaded}
          onClick={() =>
            void run(async () => {
              await store.deleteEverything(account);
              go(links.home, { replace: true });
              store.show({ text: account ? "Your account was deleted" : "Your data was deleted" });
            })
          }
        >
          {busy ? "Deleting…" : account ? "Delete my account" : "Delete my data"}
        </button>
      </div>
      <ErrorText>{check.error || error}</ErrorText>
    </Dialog>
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
