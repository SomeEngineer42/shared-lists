import type { Group } from "./group";

export interface Env {
  GROUPS: DurableObjectNamespace<Group>;
  CREATE_LIMIT: RateLimit;
  API_LIMIT: RateLimit;
  PACE: string;
}
