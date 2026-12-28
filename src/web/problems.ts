/**
 * Tells the service when the app crashes, so that a broken version doesn't go unnoticed. It sends the
 * kind of error and where in the app's own files it happened. The message stays here, because it
 * could contain something from a list.
 */
const MOST_PER_VISIT = 3;
const sent = new Set<string>();

function report(error: unknown): void {
  if (!(error instanceof Error)) return;
  // The first of our files in the stack. Without one it came from something like an extension.
  const place = /\/assets\/([\w-]+\.js:\d+:\d+)/.exec(error.stack ?? "")?.[1];
  if (!place || sent.has(place) || sent.size >= MOST_PER_VISIT) return;
  sent.add(place);
  void fetch("/api/problem", {
    method: "POST",
    keepalive: true,
    body: JSON.stringify({ name: error.name, place }),
  }).catch(() => {});
}

export function reportProblems(): void {
  addEventListener("error", (event) => report(event.error));
  addEventListener("unhandledrejection", (event) => report(event.reason));
}
