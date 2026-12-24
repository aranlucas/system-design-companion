import { readFileSync } from "node:fs";
import { convertV4MiniflareOptions, Miniflare, Response as RuntimeResponse } from "miniflare";
import { build } from "vite";
import config from "../../cloudflare.config.ts";

type UpstreamInit = { headers: Headers; body: string };

type Upstream = (url: string, init: UpstreamInit) => Promise<Response>;

async function bundleWorker() {
  const result = await build({
    configFile: false,
    logLevel: "error",
    publicDir: false,
    ssr: { target: "webworker", noExternal: true },
    resolve: { conditions: ["workerd", "worker", "module", "browser"] },
    build: {
      ssr: "src/worker/index.ts",
      write: false,
      rolldownOptions: {
        external: [/^cloudflare:/, /^node:/],
        output: { codeSplitting: false },
      },
    },
  });

  if (!("output" in result)) {
    throw new Error("Expected one Worker bundle");
  }

  return result.output[0].code;
}

/**
 * The real Worker in workerd, with the deployed compatibility date and flags. Every
 * outbound request, including each redirect the runtime follows, goes to `upstream`.
 */
export async function workersRuntime(upstream: Upstream) {
  const { worker } = config({ isPreview: false, mode: "production" });

  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: await bundleWorker(),
      compatibilityDate: worker?.compatibilityDate,
      compatibilityFlags: worker?.compatibilityFlags,
      d1Databases: ["DB"],
      kvNamespaces: ["OAUTH_KV"],
      r2Buckets: ["BUCKET"],
      durableObjects: { ROOM: { className: "DiagramRoom", useSQLite: true } },
      bindings: {
        AUTH_CLIENT_ID: "test-client",
        AUTH_CLIENT_SECRET: "test-secret",
        BETTER_AUTH_SECRET: "test-only-long-secret-for-session-signatures",
        MCP_EVENT_CALLBACK_HOSTS: "receiver.example.com",
      },
      outboundService: async (request: Request) => {
        const response = await upstream(request.url, {
          headers: new Headers([...request.headers]),
          body: await request.text(),
        });

        return new RuntimeResponse(await response.text(), {
          status: response.status,
          headers: [...response.headers],
        });
      },
    }),
  );

  const db = await runtime.getD1Database("DB");
  const migration = readFileSync("migrations/0001_better_auth.sql", "utf8");
  await db.batch(
    migration
      .split(";")
      .filter((statement) => statement.trim())
      .map((statement) => db.prepare(statement)),
  );

  return runtime;
}
