import { useState } from "preact/hooks";
import { renderSVG } from "uqr";
import { INACTIVE_AFTER, LIMITS, TAKEOVER_NOTICE } from "../../shared/limits";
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
      <TakeoverPanel group={group} />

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
                {member.automatic && <span class="role">Connected</span>}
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

      {!info.members.some((m) => m.automatic) && (
        <section>
          <h2>Home Assistant</h2>
          <p>
            If you run Home Assistant at home, it can show these lists on its dashboards and add to
            them by voice. <a href={HOME_ASSISTANT_GUIDE}>See how to connect it</a>
          </p>
        </section>
      )}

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
        {group.people.length > 1 ? "Leave this group" : "Delete this group"}
      </button>

      {selected && (
        <MemberDialog group={group} member={selected} onClose={() => setSelected(null)} />
      )}
      {leaving && <LeaveDialog group={group} onClose={() => setLeaving(false)} />}
    </main>
  );
}

const HOME_ASSISTANT_GUIDE =
  "https://github.com/SomeEngineer42/shared-lists/blob/main/docs/home-assistant.md";

const DAY = 24 * 60 * 60 * 1000;

const longDate = (time: number) =>
  new Date(time).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });

/** Lets a member take over from owners who are away, and lets an owner who is back decline. */
function TakeoverPanel({ group }: { group: GroupClient }) {
  const { busy, error, run } = useRequest();
  const { credentials } = group;
  const { takeover, ownersAway, members } = group.snapshot!.group;
  const iAmOwner = group.me?.role === "owner";
  const days = INACTIVE_AFTER / DAY;
  const button = (label: string, action: () => Promise<unknown>, secondary = false) => (
    <button
      type="button"
      class={secondary ? "button secondary" : "button"}
      disabled={busy}
      onClick={() => void run(async () => void (await action()))}
    >
      {label}
    </button>
  );

  if (takeover) {
    const mine = takeover.by === credentials.memberId;
    const name = members.find((m) => m.id === takeover.by)?.name ?? "Someone";
    return (
      <section class="notice">
        <h2>{mine ? "You asked to become an owner" : `${name} asked to become an owner`}</h2>
        <p>
          No owner had used this group for {days} days.{" "}
          {iAmOwner
            ? `Unless an owner declines, ${name} becomes an owner too on ${longDate(takeover.at)}. You stay an owner either way.`
            : `It happens on ${longDate(takeover.at)}, unless an owner declines before then.`}
        </p>
        <div class="actions">
          {iAmOwner && button("Make an owner now", () => api.makeOwner(credentials, takeover.by))}
          {iAmOwner && button("Decline", () => api.stopTakeover(credentials), true)}
          {mine && button("Cancel my request", () => api.stopTakeover(credentials), true)}
        </div>
        <ErrorText>{error}</ErrorText>
      </section>
    );
  }
  if (!ownersAway || iAmOwner) return null;
  return (
    <section class="notice">
      <h2>No owner has been here for {days} days</h2>
      <p>
        You can ask to become an owner too, so that someone can manage this group. The owners see
        your request when they open the app, and have {TAKEOVER_NOTICE / DAY} days to decline.
      </p>
      {button("Ask to become an owner", () => api.askToTakeOver(credentials))}
      <ErrorText>{error}</ErrorText>
    </section>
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
  const expires = longDate(invite.expires);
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
  const removeButton = (label: string) => (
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
      {label}
    </button>
  );
  if (member.automatic) {
    return (
      <Dialog title={member.name} onClose={onClose}>
        <p>
          This is a Home Assistant system. Anyone who uses it can see and change the lists in this
          group. If you disconnect it, it stops at once, the items it added stay here, and any
          invite link stops working.
        </p>
        {removeButton("Disconnect")}
        <ErrorText>{error}</ErrorText>
      </Dialog>
    );
  }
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
      {removeButton("Remove from group")}
      <ErrorText>{error}</ErrorText>
    </Dialog>
  );
}

function LeaveDialog({ group, onClose }: { group: GroupClient; onClose: () => void }) {
  const { busy, error, run } = useRequest();
  const { name } = group.snapshot!.group;
  const others = group.people.filter((m) => m.id !== group.credentials.memberId);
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
          {INACTIVE_AFTER / DAY} days.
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
