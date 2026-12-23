import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { GroupClient } from "./group-client";
import { store } from "./store";

export function Icon({ name }: { name: "back" | "people" | "plus" | "more" | "chevron" | "drag" }) {
  const paths = {
    back: "M15 5l-7 7 7 7",
    people:
      "M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.5a3.5 3.5 0 010 6.5M18 14.5c2.1.8 3.5 2.8 3.5 5.5",
    plus: "M12 5v14M5 12h14",
    more: "M5 12h.01M12 12h.01M19 12h.01",
    chevron: "M9 6l6 6-6 6",
    drag: "M5 9h14M5 15h14",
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

/** Follows Google's branding rules, which fix the logo's colors, the wording and the font. */
export function GoogleButton() {
  return (
    <a class="google" href="/api/auth/google" onClick={() => store.beforeSignIn()}>
      <svg viewBox="0 0 48 48" aria-hidden="true">
        <path
          fill="#EA4335"
          d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
        />
        <path
          fill="#4285F4"
          d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
        />
        <path
          fill="#FBBC05"
          d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
        />
        <path
          fill="#34A853"
          d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
        />
      </svg>
      Continue with Google
    </a>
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
