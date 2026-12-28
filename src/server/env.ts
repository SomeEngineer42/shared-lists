import type { Account } from "./account";
import type { Group } from "./group";

export interface Env {
  GROUPS: DurableObjectNamespace<Group>;
  ACCOUNTS: DurableObjectNamespace<Account>;
  CREATE_LIMIT: RateLimit;
  API_LIMIT: RateLimit;
  /** Counts for the health check. See metrics.ts. */
  METRICS: AnalyticsEngineDataset;
  PACE: string;
  /** Secrets. Google sign-in is offered only when both are set. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Stands in for Google's servers in the browser test. Never set it on the real service. */
  GOOGLE_TEST_SERVER?: string;
}
