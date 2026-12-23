import { useState } from "preact/hooks";
import { renderSVG } from "uqr";
import { INACTIVE_AFTER, LIMITS } from "../../shared/limits";
import type { Invite, Member } from "../../shared/protocol";
import { api } from "../api";
import type { GroupClient } from "../group-client";
import { Dialog, ErrorText, Icon, LineForm, SyncNote, useRequest } from "../parts";
import { go, links } from "../router";
import { store } from "../store";

export function GroupPage({ group }: { group: GroupClient }) {
  const [selected, setSelected] = useState<Member | null>(null);
  const [leaving, setLeaving] = useState(false);
  const { busy, error, run } = useRequest();
  const info = group.snapshot?.group;
  if (!info) return <main class="page">Loading…</main>;

  const { credentials } = group;
  const iAmOwner = group.me?.role === "owner";
  const lists = group.view.lists.length;
  return (
    <main class="page">
      <nav class="top">
        <a href={links.home} class="icon-button" aria-label="My lists">
          <Icon name="back" />
        </a>
      </nav>
      <h1>{info.name}</h1>
      <SyncNote groups={[group]} />

      <section>
        <h2>Invite people</h2>
        {iAmOwner || info.membersCanInvite ? (
          <InvitePanel group={group} canCancel={iAmOwner} lists={lists} />
        ) : (
          <p>Ask an owner of this group to invite someone.</p>
        )}
      </section>

      <section>
        <h2>People</h2>
        <ul class="members">
          {info.members.map((member) => {
            const me = member.id === credentials.memberId;
            const label = (
              <>
                <span class="name">
                  {member.name}
                  {me && " (you)"}
                </span>
                {member.role === "owner" && <span class="role">Owner</span>}
              </>
            );
            return (
              <li key={member.id}>
                {iAmOwner && !me && member.role === "member" ? (
                  <button type="button" onClick={() => setSelected(member)}>
                    {label}
                    <Icon name="chevron" />
                  </button>
                ) : (
                  <div>{label}</div>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      {iAmOwner && (
        <section>
          <h2>Settings</h2>
          <LineForm
            key={info.name}
            label="Group name"
            button="Rename"
            value={info.name}
            maxLength={LIMITS.groupName}
            onSubmit={(name) => void run(async () => void (await api.update(credentials, { name })))}
          />
          <label class="switch">
            <input
              type="checkbox"
              checked={info.membersCanInvite}
              disabled={busy}
              onChange={(event) => {
                const membersCanInvite = event.currentTarget.checked;
                void run(async () => void (await api.update(credentials, { membersCanInvite })));
              }}
            />
            Members can invite people
          </label>
          <ErrorText>{error}</ErrorText>
        </section>
      )}

      <button type="button" class="button danger" onClick={() => setLeaving(true)}>
        {info.members.length > 1 ? "Leave this group" : "Delete this group"}
      </button>

      {selected && (
        <MemberDialog group={group} member={selected} onClose={() => setSelected(null)} />
      )}
      {leaving && <LeaveDialog group={group} onClose={() => setLeaving(false)} />}
    </main>
  );
}

function InvitePanel(props: { group: GroupClient; canCancel: boolean; lists: number }) {
  const { credentials } = props.group;
  const [invite, setInvite] = useState<Invite | null>(null);
  const { busy, error, run } = useRequest();
  if (!invite) {
    return (
      <>
        <p>
          Anyone you invite can see and change{" "}
          {props.lists === 1 ? "the list" : `all ${props.lists} lists`} in this group.
        </p>
        <button
          type="button"
          class="button"
          disabled={busy}
          onClick={() => void run(async () => setInvite(await api.invite(credentials)))}
        >
          Get an invite link
        </button>
        <ErrorText>{error}</ErrorText>
      </>
    );
  }

  const link = links.invite(credentials.groupId, invite.secret);
  const expires = new Date(invite.expires).toLocaleDateString([], {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
  return (
    <div class="invite">
      <img
        alt="QR code for the invite link"
        src={`data:image/svg+xml,${encodeURIComponent(renderSVG(link, { border: 2 }))}`}
      />
      <div class="stack">
        <input
          readOnly
          aria-label="Invite link"
          value={link}
          onFocus={(event) => event.currentTarget.select()}
        />
        <div class="actions">
          <button
            type="button"
            class="button"
            onClick={() =>
              void navigator.clipboard.writeText(link).then(
                () => store.show({ text: "Link copied" }),
                () => store.show({ text: "Copying didn’t work. Select the link and copy it." }),
              )
            }
          >
            Copy link
          </button>
          {"share" in navigator && (
            <button
              type="button"
              class="button secondary"
              // Closing the share menu without choosing anything is reported as an error.
              onClick={() => void navigator.share({ url: link }).catch(() => {})}
            >
              Share
            </button>
          )}
        </div>
        <p class="quiet">Works for anyone who has it until {expires}.</p>
        {props.canCancel && (
          <button
            type="button"
            class="text-button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await api.cancelInvite(credentials);
                setInvite(null);
                store.show({ text: "Invite link cancelled" });
              })
            }
          >
            Cancel this link
          </button>
        )}
        <ErrorText>{error}</ErrorText>
      </div>
    </div>
  );
}

function MemberDialog(props: { group: GroupClient; member: Member; onClose: () => void }) {
  const { group, member, onClose } = props;
  const { busy, error, run } = useRequest();
  return (
    <Dialog title={member.name} onClose={onClose}>
      <p>
        Owners can invite and remove people and change settings. An owner can’t be removed by
        another owner.
      </p>
      <button
        type="button"
        class="button secondary"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            await api.makeOwner(group.credentials, member.id);
            onClose();
          })
        }
      >
        Make an owner
      </button>
      <p>
        If you remove {member.name}, they lose access at once and stop seeing changes. They keep
        their own private copy of the lists as they are now. The items they added stay here. Any
        invite link stops working, so to bring them back, send a new one.
      </p>
      <button
        type="button"
        class="button danger"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            await api.remove(group.credentials, member.id);
            onClose();
          })
        }
      >
        Remove from group
      </button>
      <ErrorText>{error}</ErrorText>
    </Dialog>
  );
}

function LeaveDialog({ group, onClose }: { group: GroupClient; onClose: () => void }) {
  const { busy, error, run } = useRequest();
  const { name, members } = group.snapshot!.group;
  const others = members.filter((m) => m.id !== group.credentials.memberId);
  const lastOwner = group.me?.role === "owner" && !others.some((m) => m.role === "owner");
  const gone = group.status === "gone";
  return (
    <Dialog title={others.length ? `Leave ${name}?` : `Delete ${name}?`} onClose={onClose}>
      {others.length === 0 && (
        <p>You’re the only person here, so its lists will be deleted for good.</p>
      )}
      {others.length > 0 && (
        <p>
          The lists stay for everyone else and are removed from this device. You’d need a new invite
          to come back.
        </p>
      )}
      {others.length > 0 && lastOwner && (
        <p>
          You’re the only owner. To choose who takes over, make someone an owner first. Otherwise it
          will be the person who has been here longest and used it in the last{" "}
          {INACTIVE_AFTER / (24 * 60 * 60 * 1000)} days.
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
              if (!gone) await api.remove(group.credentials, group.credentials.memberId);
              go(links.home, { replace: true });
              store.forgetGroup(group.id);
            })
          }
        >
          {others.length ? "Leave" : "Delete"}
        </button>
      </div>
      <ErrorText>{error}</ErrorText>
    </Dialog>
  );
}
