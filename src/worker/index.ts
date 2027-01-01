import { editorIdentity, redeemTicket } from "./editor-access.ts";
import { z } from "zod";
import { requiredValue } from "../shared/required-value.ts";
import { zValidator } from "@hono/zod-validator";
import { Hono, type Handler, type MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import {
  browserUser,
  requireBrowserUser,
  requireSameOrigin,
  browserLogin,
  browserCallback,
  browserLogout,
  browserAuthConfigured,
} from "./browser-auth.ts";
import { readBounded, MAX_JSON_BYTES, takeBudget } from "./request-limits.ts";
import { startInterview } from "./interviewer.ts";
import { AUTHORIZE_ENDPOINT, AUTH_CALLBACK_PATH, isOAuthPath } from "./oauth-paths.ts";
import type { McpPrincipal } from "./principal.ts";
import {
  createBody,
  paginationQuery,
  renameBody,
  restoreBody,
  snapshotBody,
  templateBody,
  tidyBody,
} from "./request-schemas.ts";
import {
  createDiagram,
  deleteDiagram,
  getFile,
  listDiagrams,
  putFile,
  listTemplates,
  room,
  saveAsTemplate,
  diagramUrl,
  ownedDiagram,
  requireOwner,
  MAX_FILE_BYTES,
  type DiagramRow,
} from "./store.ts";

export { DiagramRoom } from "./room.ts";

type DiagramVariables = {
  diagram: DiagramRow;
  /** The signed-in owner, from the browser session or an embedded editor session. */
  userId: string;
  room: ReturnType<typeof room>;
};

type WorkerEnv = { Bindings: Env; Variables: DiagramVariables };

const app = new Hono<WorkerEnv>();

app.onError((error, c) => {
  if (error instanceof HTTPException) {
    return c.json({ error: error.message }, error.status);
  }

  // eslint-disable-next-line no-console -- Operational failure reporting must remain visible to the host error logs.
  console.error(JSON.stringify({ event: "worker_error", name: error.name }));

  return c.json({ error: "Unexpected server error. Please try again." }, 500);
});

app.notFound((c) => c.json({ error: "not found" }, 404));

app.get("/api/auth/session", async (c) => {
  c.header("Cache-Control", "no-store");

  return c.json({
    signedIn: Boolean(await browserUser(c.req.raw, c.env)),
    authEnabled: browserAuthConfigured(c.env),
  });
});

app.get("/api/auth/login", (c) => browserLogin(c.req.raw, c.env));

app.post("/api/auth/logout", (c) => browserLogout(c.req.raw, c.env));

app.get("/.well-known/openai-apps-challenge", (c) => {
  c.header("Cache-Control", "no-store");

  return c.env.OPENAI_APPS_CHALLENGE
    ? c.text(c.env.OPENAI_APPS_CHALLENGE)
    : c.text("Verification is not configured.", 404);
});

app.get("/api/templates", async (c) => {
  c.header("Cache-Control", "no-store");

  return c.json(await listTemplates(c.env, await requireBrowserUser(c.req.raw, c.env)));
});

app.use("/api/*", async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    requireSameOrigin(c.req.raw);
  }

  await next();
});

app.post("/api/embed/:id{[A-Za-z0-9_-]{8,64}}", async (c) => {
  const ticket = await c.req.text();

  if (!z.uuid().safeParse(ticket).success) {
    return c.body(null, 403);
  }

  return redeemTicket(c.env, c.req.param("id"), ticket, new URL(c.req.url).origin);
});

app.get("/api/diagrams", zValidator("query", paginationQuery), async (c) => {
  const { limit, cursor } = c.req.valid("query");
  const userId = await requireBrowserUser(c.req.raw, c.env);
  c.header("Cache-Control", "no-store");

  return c.json(await listDiagrams(c.env, limit, cursor, userId));
});

app.post("/api/diagrams", zValidator("json", createBody), async (c) => {
  const { name, template } = c.req.valid("json");
  const userId = await requireBrowserUser(c.req.raw, c.env);
  const d = await createDiagram(c.env, name, template === "" ? undefined : template, userId);

  return c.json({ ...d, link: diagramUrl(new URL(c.req.url).origin, d.id) });
});

// Owner-authenticated route also permits retrying interrupted erasure after links revoke.
app.delete("/api/diagrams/:id{[A-Za-z0-9_-]+}", async (c) => {
  const id = c.req.param("id");
  await requireOwner(c.env, id, await requireBrowserUser(c.req.raw, c.env));
  await deleteDiagram(c.env, id);

  return c.body(null, 204);
});

app.get("/d/:id{[A-Za-z0-9_-]+}/", (c) => c.redirect(`/d/${c.req.param("id")}`));

app.get("/d/:id{[A-Za-z0-9_-]+}", async (c) => {
  const id = c.req.param("id");
  const embed = await editorIdentity(c.req.raw, c.env, id);
  const user = embed?.sub ?? (await browserUser(c.req.raw, c.env));

  if (!user) {
    return browserLogin(c.req.raw, c.env, `/d/${id}`);
  }

  if (!(await ownedDiagram(c.env, id, user))) {
    return c.text("Only the diagram owner can open this board.", 403);
  }

  if (new URL(c.req.url).search && (!embed || c.req.query("k") !== undefined)) {
    return c.redirect(`/d/${id}`);
  }

  const page = await c.env.ASSETS.fetch(new URL("/", c.req.url));
  const response = new Response(page.body, page);
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Referrer-Policy", "no-referrer");

  return response;
});

// Check ownership before dispatching any API or socket request.
const authorizeDiagram: MiddlewareHandler<WorkerEnv> = async (c, next) => {
  const id = requiredValue(c.req.param("id"), 'c.req.param("id")');
  const embed = await editorIdentity(c.req.raw, c.env, id);

  const userId = embed?.sub ?? (await requireBrowserUser(c.req.raw, c.env));
  const diagram = await ownedDiagram(c.env, id, userId);

  if (!diagram) {
    return c.json({ error: "invalid link" }, 403);
  }

  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    await takeBudget(c.env, `board-write:${id}`, 120);
  }

  c.header("Cache-Control", "no-store");
  c.set("diagram", diagram);
  c.set("userId", userId);
  c.set("room", room(c.env, id));
  await next();

  return c.res;
};

const deleteAuthorizedDiagram: Handler<WorkerEnv> = async (c) => {
  if (c.var.diagram.is_template) {
    return c.json({ error: "Templates cannot be deleted here" }, 400);
  }

  requireSameOrigin(c.req.raw);
  await requireOwner(c.env, c.var.diagram.id, await requireBrowserUser(c.req.raw, c.env));
  await deleteDiagram(c.env, c.var.diagram.id);

  return c.body(null, 204);
};

const diagrams = new Hono<WorkerEnv>();

diagrams.use("*", authorizeDiagram);

diagrams.post("/interview", (c) => startInterview(c.req.raw, c.env, c.var.diagram.id));

diagrams.get("/interview-context", async (c) => {
  c.header("Cache-Control", "no-store");

  return c.json({ scene: JSON.stringify(await c.get("room").getGraph()) });
});

diagrams.get("/", (c) => c.json({ id: c.var.diagram.id, name: c.var.diagram.name }));

diagrams.delete("/", deleteAuthorizedDiagram);

diagrams.put("/files/:file{[A-Za-z0-9_-]{1,128}}", (c) =>
  putFile(c.env, c.var.diagram.id, c.req.param("file"), c.req.raw),
);

diagrams.get("/files/:file{[A-Za-z0-9_-]{1,128}}", (c) =>
  getFile(c.env, c.var.diagram.id, c.req.param("file")),
);

diagrams.post("/rename", zValidator("json", renameBody), async (c) => {
  const { name } = c.req.valid("json");
  await c.env.DB.prepare("UPDATE diagrams SET name = ?, updated_at = ? WHERE id = ?")
    .bind(name, Date.now(), c.var.diagram.id)
    .run();
  await c.var.room.rename(name);

  return c.json({ ok: true, name });
});

diagrams.get("/snapshots", async (c) => c.json(await c.var.room.listSnapshots()));

diagrams.post("/snapshots", zValidator("json", snapshotBody), async (c) => {
  const { name } = c.req.valid("json");

  return c.json(await c.var.room.snapshot(name, "named"));
});

diagrams.post("/restore", zValidator("json", restoreBody), async (c) => {
  const { snapshotId } = c.req.valid("json");

  return c.json(await c.var.room.restore(snapshotId));
});

diagrams.post("/tidy", zValidator("json", tidyBody), async (c) => {
  // Optional { frames: [id | null] }; null is the top level. Default: whole diagram.
  const { frames } = c.req.valid("json");

  return c.json(await c.var.room.tidy(frames?.length ? frames : undefined, "system"));
});

diagrams.post("/template", zValidator("json", templateBody), async (c) => {
  const { name, description } = c.req.valid("json");

  return c.json(await saveAsTemplate(c.env, c.var.diagram.id, name, description, c.var.userId));
});

app.route("/api/d/:id{[A-Za-z0-9_-]+}", diagrams);

const sockets = new Hono<WorkerEnv>();

sockets.use("*", authorizeDiagram);

sockets.delete("/", deleteAuthorizedDiagram);

// Preserve the Durable Object's upgrade response and WebSocket; Hono only routes the request.
sockets.all("*", (c) => {
  requireSameOrigin(c.req.raw);

  return c.var.room.fetch(c.req.raw);
});

app.route("/ws/:id{[A-Za-z0-9_-]+}", sockets);

app.all(AUTH_CALLBACK_PATH, (c) => browserCallback(c.req.raw, c.env));

app.all(AUTHORIZE_ENDPOINT, async (c) => {
  const { oauthRoutes } = await import("./oauth.ts");

  return oauthRoutes(c.req.raw, c.env);
});

async function dispatchMcp(request: Request, env: Env, principal: McpPrincipal) {
  const { handleMcp } = await import("./mcp.ts");

  return handleMcp(request, env, principal);
}

// The OAuth provider fronts /mcp and owns its own discovery, token, registration,
// authorize and callback endpoints. Canvas traffic never touches it: the path
// check runs first so the provider is only loaded for requests that need it.
const worker = {
  fetch: async (request: Request, env: Env, ctx: ExecutionContext) => {
    if (request.body && !["GET", "HEAD"].includes(request.method)) {
      const maxBytes = new URL(request.url).pathname.includes("/files/")
        ? MAX_FILE_BYTES
        : MAX_JSON_BYTES;

      try {
        if (Number(request.headers.get("Content-Length") ?? 0) > maxBytes) {
          return Response.json({ error: "Request body is too large." }, { status: 413 });
        }

        const body = await readBounded(request.body, maxBytes);
        request = new Request(request, { method: request.method, body });
      } catch (error) {
        if (error instanceof HTTPException) {
          return Response.json({ error: error.message }, { status: error.status });
        }

        throw error;
      }
    }

    if (!isOAuthPath(new URL(request.url).pathname)) {
      return app.fetch(request, env, ctx);
    }

    const { oauthProvider } = await import("./oauth.ts");

    return oauthProvider(new URL(request.url).origin, app, dispatchMcp).fetch(request, env, ctx);
  },
};

export default worker;
