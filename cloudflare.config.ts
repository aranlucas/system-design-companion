import { bindings, defineConfig, exports } from "cf/config";

import * as entrypoint from "./src/worker/index.ts" with { type: "cf-worker" };

// The paths the assets router must send to the Worker, not to index.html. Vite's dev server refuses
// to load any file this config imports, so never import a module the Worker also uses.
const RUN_WORKER_FIRST = [
  "/api/*",
  "/ws/*",
  "/d/*",
  "/mcp",
  "/authorize",
  "/oauth/*",
  "/.well-known/oauth-*",
  "/.well-known/openai-apps-challenge",
];

const COMPATIBILITY_FLAGS = ["nodejs_compat", "global_fetch_strictly_public"];

// The Vite plugin passes only declared secrets to the local Worker. They are declared for the dev
// server alone, so builds and deploys are unchanged. The values come from .env.schema.
function devSecrets(mode: string | undefined) {
  if (mode !== "development") {
    return {};
  }

  return {
    BETTER_AUTH_SECRET: bindings.secret(),
    ZEROROUTER_API_KEY: bindings.secret(),
    AUTH_CLIENT_ID: bindings.secret(),
    AUTH_CLIENT_SECRET: bindings.secret(),
    MCP_EVENT_CALLBACK_HOSTS: bindings.secret(),
    OPENAI_APPS_CHALLENGE: bindings.secret(),
  };
}

// Durable Object history: DiagramRoom was provisioned as a SQLite class; keep it declared.
const worker = {
  name: "system-design-companion",
  compatibilityDate: "2026-09-01",
  entrypoint,
  exports: {
    DiagramRoom: exports.durableObject({ storage: "sqlite" }),
  },
};

export default defineConfig((ctx) => {
  return {
    worker: {
      ...worker,
      compatibilityFlags: COMPATIBILITY_FLAGS,
      observability: {
        enabled: true,
      },
      assets: {
        notFoundHandling: "single-page-application",
        runWorkerFirst: RUN_WORKER_FIRST,
      },
      // Previews get their own D1, R2 and OAuth KV so they never touch production data.
      // Each Preview also gets its own Durable Object storage.
      env: {
        DB: bindings.d1({
          name: ctx.isPreview ? "system-design-companion-preview" : "system-design-companion",
          id: ctx.isPreview
            ? "511519d3-cbd6-44be-8f66-a67e835bc5eb"
            : "821bb52f-1ad9-4534-9db0-09232af6e753",
        }),
        BUCKET: bindings.r2({
          name: ctx.isPreview ? "system-design-companion-preview" : "system-design-companion",
        }),
        OAUTH_KV: bindings.kv({
          id: ctx.isPreview
            ? "274ca9d72ca54cb39cb05ca61d50b21b"
            : "41212830bf3f4cf983bfe78f6e86a55d",
        }),
        // Passing the Worker definition, not just its name, types env.ROOM as DiagramRoom.
        ROOM: bindings.durableObject({ worker, exportName: "DiagramRoom" }),
        ASSETS: bindings.assets(),
        ...devSecrets(ctx.mode),
      },
    },
  };
});
