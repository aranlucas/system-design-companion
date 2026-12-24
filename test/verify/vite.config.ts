// Runs the app and Worker locally with throwaway storage. worker.ts stands in for shared auth.
// Sign-in needs HTTPS, so the state directory must hold cert.pem and key.pem.
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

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
    cloudflare({
      persistState: { path: state },
      types: { generate: false },
      config: (loaded) => {
        const workerFirst = loaded.worker.assets?.runWorkerFirst;

        return {
          ...loaded,
          worker: {
            ...loaded.worker,
            entrypoint: path("worker.ts"),
            assets: {
              ...loaded.worker.assets,
              runWorkerFirst: Array.isArray(workerFirst) ? [...workerFirst, "/verify/*"] : true,
            },
            env: {
              ...loaded.worker.env,
              AUTH_CLIENT_ID: { type: "text", value: "verify" },
              AUTH_CLIENT_SECRET: { type: "text", value: "verify-only-client-secret" },
              BETTER_AUTH_SECRET: {
                type: "text",
                value: "verify-only-session-secret-32-characters",
              },
            },
          },
        };
      },
    }),
  ],
});
