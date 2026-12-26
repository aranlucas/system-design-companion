import { browserEnv, sessionCookie } from "@test/helpers/browser-principal.ts";
import { z } from "zod";
import { promiseResult } from "@/shared/promise-result.ts";
import { requiredTestValue } from "@test/helpers/required-test-value.ts";
import type { JsonInput } from "@test/helpers/response-schemas.ts";
import {
  apiFailureSchema,
  createdSchema,
  diagramPageSchema,
  errorBodySchema,
  jsonObjectSchema,
  protectedResourceSchema,
  snapshotInfoSchema,
  templateInfoSchema,
  withIdSchema,
} from "@test/helpers/response-schemas.ts";
// Worker HTTP routes with real DiagramRooms and SQL on fake R2.
import { describe, expect, it, vi } from "vitest";
import { apiErrorMessage, type ApiFailure } from "@/app/api-error.ts";
import worker from "@/worker/index.ts";
import { createDiagram } from "@/worker/store.ts";
import { testCtx, type TestEnv } from "@test/helpers/fakes.ts";

function req(path: string, init?: RequestInit): Request {
  const headers = new Headers(init?.headers);

  if (!headers.has("Cookie")) {
    headers.set("Cookie", sessionCookie());
  }

  if (!headers.has("Origin")) {
    headers.set("Origin", "https://design.example");
  }

  return new Request(`https://design.example${path}`, { ...init, headers });
}

/** The Worker's default export, with the execution context the runtime always passes. */
function call(env: TestEnv, request: Request) {
  return worker.fetch(request, env.env, testCtx());
}

function post(env: TestEnv, path: string, payload: JsonInput) {
  return promiseResult(() => {
    return call(
      env,
      req(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
    );
  });
}

/** Response bodies the API returns. */
type Created = { id: string; name: string; link: string };

type ListedDiagram = { id: string; name: string };

type DiagramPage = { items: ListedDiagram[]; nextCursor: string | null };

type WithId = { id: string };

type ErrorBody = { error: string };

type TemplateInfo = { id: string; name: string };

type SnapshotInfo = { id: string; name: string };

type InvalidBodyCase = [route: string, payload: JsonInput];

/** The RFC 9728 document the OAuth provider serves for the MCP endpoint. */
type ProtectedResource = { resource: string; authorization_servers: string[] };

const invalidBodies: InvalidBodyCase[] = [
  ["/api/diagrams", { name: 42 }],
  ["/api/diagrams", { name: "x".repeat(121) }],
  ["/api/diagrams", { template: 42 }],
  ["/api/diagrams", null],
  ["/api/diagrams", []],
  ["/snapshots", { name: [] }],
  ["/restore", {}],
  ["/restore", { snapshotId: "" }],
  ["/restore", { snapshotId: 42 }],
  ["/tidy", { frames: "frame1" }],
  ["/tidy", { frames: [42] }],
  ["/tidy", { frames: [""] }],
  ["/template", {}],
  ["/template", { name: "  " }],
  ["/template", { name: "Valid", description: 42 }],
];

async function body(res: Response) {
  return jsonObjectSchema.parse(await res.json());
}

async function create(env: TestEnv, name: string, template?: string) {
  const res = await post(env, "/api/diagrams", template ? { name, template } : { name });
  expect(res.status).toBe(200);

  return createdSchema.parse(await body(res)) satisfies Created;
}

const put = (env: TestEnv, path: string, bytes: BodyInit, type = "image/png") =>
  call(env, req(path, { method: "PUT", headers: { "Content-Type": type }, body: bytes }));

describe("diagrams API", () => {
  it("rejects old links for signed-out and non-owner requests", async () => {
    const env = browserEnv();
    const board = await create(env, "Private");
    env.db.write(
      "INSERT INTO diagram_library (diagram_id, access_key) VALUES (?, ?)",
      board.id,
      "legacy",
    );
    const redirect = await call(env, req(`/d/${board.id}?k=legacy`));
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get("Location")).toBe(`/d/${board.id}`);

    const paths = [
      `/api/d/${board.id}`,
      `/api/d/${board.id}/files/image`,
      `/ws/${board.id}`,
      `/api/d/${board.id}/interview-context`,
    ];

    const signedOut = await Promise.all(
      paths.map((path) =>
        promiseResult(() => call(env, req(`${path}?k=legacy`, { headers: { Cookie: "" } }))),
      ),
    );

    expect(signedOut.map((response) => response.status)).toEqual(paths.map(() => 401));

    env.db.write("UPDATE diagram_owners SET user_id = ? WHERE diagram_id = ?", "other", board.id);

    const denied = await Promise.all(
      [...paths, `/d/${board.id}`].map((path) =>
        promiseResult(() => call(env, req(`${path}?k=legacy`))),
      ),
    );

    expect(denied.map((response) => response.status)).toEqual([403, 403, 403, 403, 403]);
  });

  it("lists existing and agent-created diagrams without browser history, preserving old links", async () => {
    const env = browserEnv();
    const old = await create(env, "Existing board");
    env.db.write("UPDATE diagrams SET created_at = ? WHERE id = ?", 1, old.id);
    // MCP uses the same createDiagram function, without any browser registration.
    const agent = await createDiagram(env.env, "Agent board", undefined, "auth%3A1");
    await post(env, `/api/d/${old.id}/template`, { name: "Template" });
    const response = await call(env, req("/api/diagrams"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const page = diagramPageSchema.parse(await response.json()) satisfies DiagramPage;
    const listed = page.items;
    expect(listed.map((d) => d.id)).toEqual([agent.id, old.id]);

    const opened = await Promise.all(
      listed.map((d) => promiseResult(() => call(env, req(`/api/d/${d.id}`)))),
    );

    expect(opened.map((result) => result.status)).toEqual([200, 200]);
    expect((await call(env, req(`/api/d/${old.id}`))).status).toBe(200);
    expect((await call(env, req(`/api/d/${old.id}?k=ignored`))).status).toBe(200);
    const again = await call(env, req("/api/diagrams"));
    expect(await again.json()).toEqual(page);
    await post(env, `/api/d/${agent.id}/rename`, { name: "Renamed" });
    const updated = await call(env, req("/api/diagrams"));
    const updatedPage = diagramPageSchema.parse(await updated.json());
    expect(updatedPage.items.some((item) => item.name === "Renamed")).toBe(true);
  });

  it("returns an empty server library before any boards exist", async () => {
    const env = browserEnv();
    expect(await (await call(env, req("/api/diagrams"))).json()).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it("paginates tied timestamps without duplicates, even after insertion and cursor-row deletion", async () => {
    const env = browserEnv();

    const created = await Promise.all(
      Array.from({ length: 5 }, (_, i) => create(env, `Board ${i}`)),
    );

    for (const d of created) {
      env.db.write("UPDATE diagrams SET created_at = ? WHERE id = ?", 100, d.id);
    }

    const expected = created
      .map((d) => d.id)
      .toSorted()
      .toReversed();

    const first = diagramPageSchema.parse(
      await (await call(env, req("/api/diagrams?limit=2"))).json(),
    ) satisfies DiagramPage;

    expect(first.items.map((d) => d.id)).toEqual(expected.slice(0, 2));
    expect(env.db.count("diagram_library")).toBe(0); // Listing must never mint access keys.
    await create(env, "Newer during pagination");
    const last = first.items[1];
    const removed = await call(env, req(`/api/d/${last.id}`, { method: "DELETE" }));
    expect(removed.status).toBe(204);

    const second = diagramPageSchema.parse(
      await (
        await call(
          env,
          req(
            `/api/diagrams?limit=2&cursor=${encodeURIComponent(requiredTestValue(first.nextCursor))}`,
          ),
        )
      ).json(),
    ) satisfies typeof first;

    expect(second.items.map((d) => d.id)).toEqual(expected.slice(2, 4));

    const third = diagramPageSchema.parse(
      await (
        await call(
          env,
          req(
            `/api/diagrams?limit=2&cursor=${encodeURIComponent(requiredTestValue(second.nextCursor))}`,
          ),
        )
      ).json(),
    ) satisfies typeof first;

    expect(third.items.map((d) => d.id)).toEqual(expected.slice(4));
    expect(third.nextCursor).toBeNull();
  });

  it("rejects invalid pagination parameters", async () => {
    const env = browserEnv();

    const params = [
      "limit=0",
      "limit=101",
      "limit=-1",
      "limit=1.5",
      "limit=all",
      "limit=",
      "cursor=bad",
      "cursor=",
      `cursor=${btoa(JSON.stringify({ createdAt: -1, id: "abcdefgh" }))}`,
    ];

    const results = await Promise.all(
      params.map((param) => promiseResult(() => call(env, req(`/api/diagrams?${param}`)))),
    );

    expect(results.every((res) => res.status === 400)).toBe(true);
  });

  it("deletes only an authorized board and disables old and library links", async () => {
    const env = browserEnv();
    const [target, keep] = await Promise.all([create(env, "Prod smoke"), create(env, "Keep")]);

    const page = diagramPageSchema.parse(
      await (await call(env, req("/api/diagrams"))).json(),
    ) satisfies DiagramPage;

    expect(page.items[0]).not.toHaveProperty("key");
    const libraryKey = "legacy";
    env.db.write("UPDATE diagram_owners SET user_id = ? WHERE diagram_id = ?", "other", target.id);
    expect((await call(env, req(`/api/d/${target.id}?k=wrong`, { method: "DELETE" }))).status).toBe(
      403,
    );
    env.db.write(
      "UPDATE diagram_owners SET user_id = ? WHERE diagram_id = ?",
      "auth%3A1",
      target.id,
    );
    expect(
      (await call(env, req(`/api/d/${target.id}?k=${libraryKey}`, { method: "DELETE" }))).status,
    ).toBe(204);

    const result = diagramPageSchema.parse(
      await (await call(env, req("/api/diagrams"))).json(),
    ) satisfies typeof page;

    expect(result.items.map((d) => d.id)).toEqual([keep.id]);

    const blocked = await Promise.all(
      ["original", libraryKey].map((key) =>
        promiseResult(() => call(env, req(`/api/d/${target.id}?k=${key}`))),
      ),
    );

    expect(blocked.map((res) => res.status)).toEqual([403, 403]);
    expect((await call(env, req(`/api/d/${keep.id}`))).status).toBe(200);
  });

  it("creates a diagram and serves its private URL", async () => {
    const env = browserEnv();
    const d = await create(env, "HLD");
    expect(d.name).toBe("HLD");
    expect(d.id).toMatch(/^[\w-]{21}$/);
    expect(d).not.toHaveProperty("key");
    const link = new URL(d.link);
    expect(link.origin).toBe("https://design.example");
    expect(link.pathname).toBe(`/d/${d.id}`);
    expect(link.search).toBe("");

    const ok = await call(env, req(`/api/d/${d.id}`));
    expect(ok.status).toBe(200);
    expect(await body(ok)).toMatchObject({ id: d.id, name: "HLD" });
  });

  it("rejects non-owners even with old keys with 403", async () => {
    const env = browserEnv();
    const d = await create(env, "HLD");
    env.db.write("DELETE FROM diagram_owners WHERE diagram_id = ?", d.id);
    const paths = [`/api/d/${d.id}`, `/api/d/${d.id}?k=wrong`, `/api/d/unknown-id`];

    const results = await Promise.all(
      paths.map((path) => promiseResult(() => call(env, req(path)))),
    );

    for (const res of results) {
      expect(res.status).toBe(403);
    }
  });

  it("renames through D1 and the room together", async () => {
    const env = browserEnv();
    const d = await create(env, "Old");
    const res = await post(env, `/api/d/${d.id}/rename`, { name: "  New  " });
    expect(res.status).toBe(200);
    const got = await call(env, req(`/api/d/${d.id}`));
    expect(await body(got)).toMatchObject({ name: "New" });
    expect((await requiredTestValue(env.rooms.get(d.id)).info()).name).toBe("New");
  });

  it("rejects invalid room names without changing the saved name", async () => {
    const env = browserEnv();
    const d = await create(env, "Original");

    const responses = await Promise.all(
      ["  ", 42, "x".repeat(121)].map((name) => post(env, `/api/d/${d.id}/rename`, { name })),
    );

    for (const response of responses) {
      expect(response.status).toBe(400);
    }

    const response = await call(env, req(`/api/d/${d.id}`));
    expect(await body(response)).toMatchObject({ name: "Original" });
  });

  it("creates from a builtin template into the live room", async () => {
    const env = browserEnv();
    const d = await create(env, "Web", "builtin:web-baseline");
    const g = await requiredTestValue(env.rooms.get(d.id)).getGraph();
    expect(g.nodes).toHaveLength(9);
    expect(g.edges).toHaveLength(8);
  });

  it("creates from a saved template via the seed path", async () => {
    const env = browserEnv();
    const src = await create(env, "Src", "builtin:read-heavy");
    const tpl = await post(env, `/api/d/${src.id}/template`, { name: "Saved" });
    expect(tpl.status).toBe(200);
    const tplId = (withIdSchema.parse(await body(tpl)) satisfies WithId).id;
    const copy = await create(env, "Copy", tplId);
    const g = await requiredTestValue(env.rooms.get(copy.id)).getGraph();
    expect(g.nodes).toHaveLength(6);
    expect(g.edges ?? []).toHaveLength(5);
  });

  it("fails loudly on unknown templates", async () => {
    const env = browserEnv();
    const res = await post(env, "/api/diagrams", { name: "X", template: "nope" });
    expect(res.status).toBe(403);
    expect((errorBodySchema.parse(await body(res)) satisfies ErrorBody).error).toMatch(
      "Template is not available",
    );
    expect(env.db.count("diagrams")).toBe(0);
  });

  it("lists builtin and saved templates", async () => {
    const env = browserEnv();

    const before = templateInfoSchema
      .array()
      .parse(await (await call(env, req("/api/templates"))).json()) satisfies TemplateInfo[];

    expect(before.some((t) => t.id === "builtin:interview")).toBe(true);
    const src = await create(env, "Src");
    await post(env, `/api/d/${src.id}/template`, { name: "Mine" });

    const after = templateInfoSchema
      .array()
      .parse(await (await call(env, req("/api/templates"))).json()) satisfies TemplateInfo[];

    expect(after.some((t) => t.name === "Mine")).toBe(true);
  });
});

describe("snapshots API", () => {
  it("snapshots, lists and restores", async () => {
    const env = browserEnv();
    const d = await create(env, "V");
    const room = requiredTestValue(env.rooms.get(d.id));
    await room.applyPatch([{ op: "add_node", label: "A" }], "human");

    const snap = await post(env, `/api/d/${d.id}/snapshots`, { name: "v1" });
    expect(snap.status).toBe(200);
    const meta = snapshotInfoSchema.parse(await body(snap)) satisfies SnapshotInfo;
    expect(meta.name).toBe("v1");

    await room.applyPatch([{ op: "add_node", label: "B" }], "human");
    const list = await call(env, req(`/api/d/${d.id}/snapshots`));
    expect(await list.json()).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: meta.id })]),
    );

    const restore = await post(env, `/api/d/${d.id}/restore`, { snapshotId: meta.id });
    expect(restore.status).toBe(200);
    const g = await room.getGraph();
    expect(requiredTestValue(g.nodes).map((n) => n.label)).toEqual(["A"]);
  });

  it("tidies through HTTP as the system origin", async () => {
    const env = browserEnv();
    const d = await create(env, "T");
    await requiredTestValue(env.rooms.get(d.id)).applyPatch(
      [{ op: "add_node", label: "A" }],
      "human",
    );
    const res = await post(env, `/api/d/${d.id}/tidy`, {});
    expect(res.status).toBe(200);
    // apply_patch already tidied it: nothing to change, so no snapshot.
    expect(await body(res)).toMatchObject({ changed: 0 });
    const scoped = await post(env, `/api/d/${d.id}/tidy`, { frames: [null] });
    expect(scoped.status).toBe(200);
  });
});

describe("files API", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

  it("stores an image in R2 and serves it back to owners only", async () => {
    const env = browserEnv();
    const d = await create(env, "F");
    expect((await put(env, `/api/d/${d.id}/files/abc123`, png)).status).toBe(204);
    // Content-addressed: a second upload of the same id is a no-op.
    expect((await put(env, `/api/d/${d.id}/files/abc123`, png)).status).toBe(204);

    const res = await call(env, req(`/api/d/${d.id}/files/abc123`));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(res.headers.get("Content-Security-Policy")).toBe("sandbox");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(png);

    expect(res.headers.get("Cache-Control")).toContain("no-store");
    expect((await call(env, req(`/api/d/${d.id}/files/nope`))).status).toBe(404);
  });

  it("rejects non-images and files over 4 MB", async () => {
    const env = browserEnv();
    const d = await create(env, "F");
    const path = `/api/d/${d.id}/files/x`;
    expect((await put(env, path, "<html>", "text/html")).status).toBe(415);
    expect((await put(env, path, new Uint8Array(4 * 1024 * 1024 + 1))).status).toBe(413);
    expect(env.bucket.objects.has(`files/${d.id}/x`)).toBe(false);
  });

  it("copies referenced images into templates and diagrams made from them", async () => {
    const env = browserEnv();
    const d = await create(env, "Source");
    await requiredTestValue(env.rooms.get(d.id)).seed([
      {
        id: "img",
        type: "image",
        fileId: "file1",
        status: "saved",
        x: 0,
        y: 0,
        width: 10,
        height: 10,
        version: 1,
        versionNonce: 1,
        isDeleted: false,
      },
    ]);
    await put(env, `/api/d/${d.id}/files/file1`, png);

    const tpl = withIdSchema.parse(
      await body(await post(env, `/api/d/${d.id}/template`, { name: "With image" })),
    ) satisfies WithId;

    const copy = await create(env, "Copy", tpl.id);
    const res = await call(env, req(`/api/d/${copy.id}/files/file1`));
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(png);
  });
});

describe("request validation", () => {
  it.each(invalidBodies)("rejects invalid JSON fields on %s: %j", async (route, payload) => {
    const env = browserEnv();
    const d = await create(env, "Validation");
    const path = route.startsWith("/api/") ? route : `/api/d/${d.id}${route}`;
    const response = await post(env, path, payload);
    expect(response.status).toBe(400);
    const failure = apiFailureSchema.parse(await response.json()) satisfies ApiFailure;
    expect(failure).toMatchObject({ success: false, error: { name: "ZodError" } });
    expect(z.object({ message: z.string() }).parse(failure.error).message).toBeTypeOf("string");
    expect(apiErrorMessage(failure, "fallback")).not.toBe("fallback");
    expect(env.db.count("diagrams")).toBe(1);
    expect(env.db.count("snapshots")).toBe(0);
  });

  it("rejects malformed JSON instead of treating it as an empty tidy request", async () => {
    const env = browserEnv();
    const d = await create(env, "Validation");

    const response = await call(
      env,
      req(`/api/d/${d.id}/tidy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{",
      }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Malformed JSON in request body" });
    expect(env.db.count("snapshots")).toBe(0);
  });

  it("keeps name defaults, trims names, and accepts JSON media types", async () => {
    const env = browserEnv();
    const response = await post(env, "/api/diagrams", {});
    expect(response.status).toBe(200);
    const d = createdSchema.parse(await response.json()) satisfies Created;
    expect(d.name).toBe("Untitled");

    const renamed = await call(
      env,
      req(`/api/d/${d.id}/rename`, {
        method: "POST",
        headers: { "Content-Type": "application/vnd.example+json; charset=utf-8" },
        body: JSON.stringify({ name: "  Trimmed  " }),
      }),
    );

    expect(await renamed.json()).toEqual({ ok: true, name: "Trimmed" });
    const snapshot = await post(env, `/api/d/${d.id}/snapshots`, {});
    expect(snapshot.status).toBe(200);
    expect(await snapshot.json()).toMatchObject({ name: "manual" });
    const tidy = await call(env, req(`/api/d/${d.id}/tidy`, { method: "POST" }));
    expect(tidy.status).toBe(200);
  });

  it("checks authorization before parsing protected request bodies", async () => {
    const env = browserEnv();
    const d = await create(env, "Validation");
    env.db.write("DELETE FROM diagram_owners WHERE diagram_id = ?", d.id);
    const response = await post(env, `/api/d/${d.id}/rename?k=wrong`, { name: 42 });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "invalid link" });
  });
});

describe("routing", () => {
  it("authorizes diagram and WebSocket subpaths before dispatching", async () => {
    const env = browserEnv();
    const d = await create(env, "Protected");

    const paths = [
      `/api/d/${d.id}/rename`,
      `/api/d/${d.id}/files/file1`,
      `/api/d/${d.id}/unknown`,
      `/ws/${d.id}`,
      `/ws/${d.id}/extra`,
    ];

    env.db.write("DELETE FROM diagram_owners WHERE diagram_id = ?", d.id);

    const responses = await Promise.all(
      paths.map((path) => promiseResult(() => call(env, req(`${path}?k=wrong`)))),
    );

    expect(responses.map((response) => response.status)).toEqual(paths.map(() => 403));
    expect(await Promise.all(responses.map((response) => response.json()))).toEqual(
      paths.map(() => ({ error: "invalid link" })),
    );
    env.db.write(
      "INSERT INTO diagram_owners (diagram_id, user_id) VALUES (?, ?)",
      d.id,
      "auth%3A1",
    );
    const unknown = await call(env, req(`/api/d/${d.id}/unknown`));
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: "not found" });
  });

  it("forwards the original WebSocket request and response to the authorized room", async () => {
    const env = browserEnv();
    const d = await create(env, "Socket");
    const response = new Response("room response", { headers: { "X-Room": d.id } });

    const fetch = vi
      .spyOn(requiredTestValue(env.rooms.get(d.id)), "fetch")
      .mockResolvedValue(response);

    const request = req(`/ws/${d.id}`, { headers: { Upgrade: "websocket" } });
    expect(await call(env, request)).toBe(response);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(request);
  });

  it("keeps file ID restrictions and strict paths", async () => {
    const env = browserEnv();
    const d = await create(env, "Paths");

    const paths = [
      `/api/d/${d.id}/files/bad.id`,
      `/api/d/${d.id}/files/${"x".repeat(129)}`,
      `/api/d/${d.id}/`,
      "/api/d/bad.id?k=wrong",
      "/api/diagrams/",
    ];

    const responses = await Promise.all(
      paths.map((path) => promiseResult(() => call(env, req(path)))),
    );

    expect(responses.map((response) => response.status)).toEqual(paths.map(() => 404));
  });

  it("answers an unauthenticated MCP request with an OAuth challenge", async () => {
    const env = browserEnv();
    const response = await post(env, "/mcp", {});
    expect(response.status).toBe(401);
    const challenge = response.headers.get("WWW-Authenticate") ?? "";
    // The client follows this to the RFC 9728 document, which names the issuer.
    expect(challenge).toContain("Bearer");
    expect(challenge).toContain(
      'resource_metadata="https://design.example/.well-known/oauth-protected-resource/mcp"',
    );
    expect(challenge).toContain('scope="mcp:read mcp:write"');
    expect(challenge).not.toContain("error=");
  });

  it("publishes protected resource metadata naming this deployment as the issuer", async () => {
    const env = browserEnv();
    const response = await call(env, req("/.well-known/oauth-protected-resource/mcp"));
    expect(response.status).toBe(200);
    const doc = protectedResourceSchema.parse(await response.json()) satisfies ProtectedResource;
    expect(doc.resource).toBe("https://design.example/mcp");
    expect(doc.authorization_servers).toEqual(["https://design.example"]);
  });

  it("reports that sign-in is unavailable until Auth client credentials are set", async () => {
    const env = browserEnv();
    delete env.env.AUTH_CLIENT_ID;
    const response = await call(env, req("/authorize?response_type=code&client_id=x"));
    expect(response.status).toBe(503);
    expect(await response.text()).toContain("AUTH_CLIENT_ID");
  });
});
