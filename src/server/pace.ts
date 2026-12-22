import { RESUME_SPREAD } from "../shared/limits";
import type { Pace } from "../shared/protocol";

export function nextMidnightUtc(now: number): number {
  const day = 24 * 60 * 60 * 1000;
  return (Math.floor(now / day) + 1) * day;
}

/**
 * The pace for the whole service. It is set by hand in wrangler.jsonc for now; choosing it from how
 * much of the daily allowance is used comes later, and devices already obey whatever this returns.
 */
export function servicePace(setting: string): Pace {
  switch (setting) {
    case "batch":
      return { mode: "batch", ms: 30_000 };
    case "open":
      return { mode: "open" };
    default:
      return { mode: "live" };
  }
}

export function holdUntilReset(now: number): Pace {
  return { mode: "hold", until: nextMidnightUtc(now), spread: RESUME_SPREAD };
}
