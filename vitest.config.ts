import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Every test comes from the same address, so the per-address limits would get in the way.
      miniflare: {
        bindings: { GOOGLE_CLIENT_ID: "test-client", GOOGLE_CLIENT_SECRET: "test-secret" },
        ratelimits: {
          CREATE_LIMIT: { namespace_id: "1001", simple: { limit: 10_000, period: 60 } },
          API_LIMIT: { namespace_id: "1002", simple: { limit: 10_000, period: 60 } },
        },
      },
    }),
  ],
  test: { include: ["test/**/*.test.ts"] },
});
