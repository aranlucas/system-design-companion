// Runs the app and Worker locally with throwaway storage. worker.ts stands in for shared auth.
// Sign-in needs HTTPS, so the state directory must hold cert.pem and key.pem.
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath, URL } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { RUN_WORKER_FIRST } from "../../src/worker/oauth-paths.ts";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

const state = path("../../.cloudflare/verify");

export default defineConfig({
  server: {
    host: "127.0.0.1",
    port: 5340,
    strictPort: true,
    https: { cert: readFileSync(`${state}/cert.pem`), key: readFileSync(`${state}/key.pem`) },
  },
  plugins: [
    react(),
    {
      // @cloudflare/vite-plugin 2.2.3 denies dev access to every import of cloudflare.config.ts,
      // including this file the Worker needs.
      name: "load-config-import",
      load: (id: string) =>
        id.endsWith("/src/worker/oauth-paths.ts") ? readFile(id, "utf8") : null,
    },
    cloudflare({
      persistState: { path: state },
      types: { generate: false },
      config: (loaded) => ({
        ...loaded,
        worker: {
          ...loaded.worker,
          entrypoint: path("worker.ts"),
          // upstream-auth.ts fetches UserInfo with redirect: "error", which the runtime rejects
          // without this flag. The deployed config does not set it: remove it here once sign-in
          // works without it.
          compatibilityFlags: [...(loaded.worker.compatibilityFlags ?? []), "fetch_redirect_error"],
          assets: {
            ...loaded.worker.assets,
            runWorkerFirst: [...RUN_WORKER_FIRST, "/verify/*"],
          },
          env: {
            ...loaded.worker.env,
            AUTH_CLIENT_ID: { type: "text", value: "verify" },
            AUTH_CLIENT_SECRET: { type: "text", value: "verify-only-client-secret" },
            BETTER_AUTH_SECRET: { type: "text", value: "verify-only-session-secret-32-characters" },
          },
        },
      }),
    }),
  ],
});
