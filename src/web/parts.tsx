import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { GroupClient } from "./group-client";

export function Icon({ name }: { name: "back" | "people" | "plus" | "more" | "chevron" }) {
  const paths = {
    back: "M15 5l-7 7 7 7",
    people:
      "M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.5a3.5 3.5 0 010 6.5M18 14.5c2.1.8 3.5 2.8 3.5 5.5",
    plus: "M12 5v14M5 12h14",
    more: "M5 12h.01M12 12h.01M19 12h.01",
    chevron: "M9 6l6 6-6 6",
  };
  return (
    <svg class={`icon icon-${name}`} viewBox="0 0 24 24" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  );
}

const clock = (time: number) =>
  new Date(time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** Says something only when changes aren't reaching other people straight away. */
export function SyncNote({ groups }: { groups: GroupClient[] }) {
  const held = groups.find((g) => g.heldUntil !== null && g.unsent > 0);
  const offline = groups.some((g) => g.status === "offline");
  const gone = groups.find((g) => g.status === "gone");
  const unsent = groups.reduce((sum, g) => sum + g.unsent, 0);
  let text = "";
  if (gone) {
    text = `${gone.snapshot?.group.name ?? "This group"} no longer exists on the server. What you see is this device’s copy.`;
  } else if (held) {
    text = `You’ve reached today’s limit for changes. New ones are saved on this device and will sync after ${clock(held.heldUntil!)}.`;
  } else if (offline) {
    text = unsent
      ? "You’re offline. Your changes are saved here and will sync when you’re back."
      : "You’re offline. You can keep using your lists.";
  }
  return (
    <p class="sync-note" role="status">
      {text}
    </p>
  );
}

/** A form that asks for one line of text. */
export function LineForm(props: {
  label: string;
  button: string;
  maxLength: number;
  value?: string;
  onSubmit: (value: string) => void;
}) {
  const [value, setValue] = useState(props.value ?? "");
  return (
    <form
      class="line-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!value.trim()) return;
        props.onSubmit(value.trim());
        setValue(props.value === undefined ? "" : value.trim());
      }}
    >
      <input
        aria-label={props.label}
        placeholder={props.label}
        value={value}
        maxLength={props.maxLength}
        onInput={(event) => setValue(event.currentTarget.value)}
        enterkeyhint="done"
        autocomplete="off"
      />
      <button type="submit" class="button" disabled={!value.trim() || value.trim() === props.value}>
        {props.button}
      </button>
    </form>
  );
}

export function Dialog(props: {
  title: string;
  onClose: () => void;
  children: ComponentChildren;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    ref.current!.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={props.title}
      onClose={props.onClose}
      onClick={(event) => {
        // A click on the backdrop lands on the dialog itself, never on its content.
        if (event.target === ref.current) ref.current!.close();
      }}
    >
      <div class="dialog-body">
        <h2>{props.title}</h2>
        {props.children}
      </div>
    </dialog>
  );
}

/** Runs a request from a button and keeps its progress and error. */
export function useRequest() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  };
  return { busy, error, run };
}

export const ErrorText = ({ children }: { children: string }) =>
  children ? (
    <p class="error" role="alert">
      {children}
    </p>
  ) : null;
