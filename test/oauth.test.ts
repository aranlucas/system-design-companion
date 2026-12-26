import { browserEnv, sessionCookie as signedCookie } from "@test/helpers/browser-principal.ts";
import { promiseResult } from "@/shared/promise-result.ts";
import { requiredTestValue } from "@test/helpers/required-test-value.ts";
import type { JsonInput } from "@test/helpers/response-schemas.ts";
import { z } from "zod";
import { jsonObjectSchema, rpcResultSchema, tokensSchema } from "@test/helpers/response-schemas.ts";
// Exercise the real OAuth provider with private browser sessions and fake storage.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "@/worker/index.ts";
import { sharedAuthOwner } from "@/worker/oauth.ts";
import { deliverDiagramEvent } from "@/worker/events.ts";
import { createDiagram, diagramUrl } from "@/worker/store.ts";
import { DiagramRoom } from "@/worker/room.ts";
import { makeRoomCtx, makeWs, testCtx, type TestEnv } from "@test/helpers/fakes.ts";

const ORIGIN = "https://design.example";

const RESOURCE = `${ORIGIN}/mcp`;

const RESOURCE_METADATA = `${ORIGIN}/.well-known/oauth-protected-resource/mcp`;

const REDIRECT = "https://client.example/callback";

const VERSION = "2026-07-28";

type Client = { client_id: string };

type Tokens = { access_token: string; refresh_token: string };

type Authorization = { clientId: string; verifier: string; callback: Response };

type TokenError = { error: string };

type RpcResult = {
  result?: { events?: unknown[]; capabilities?: Record<string, JsonInput> };
  error?: unknown;
};

let env: TestEnv;

type UpstreamFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

let upstream: ReturnType<typeof vi.fn<UpstreamFetch>>;

beforeEach(() => {
  env = browserEnv();
  env.env.BETTER_AUTH_SECRET = "test-only-long-secret-for-session-signatures";
  env.env.AUTH_CLIENT_ID = "upstream-client";
  env.env.AUTH_CLIENT_SECRET = "upstream-secret";
  vi.stubGlobal("Cloudflare", { compatibilityFlags: { global_fetch_strictly_public: true } });
  upstream = vi.fn((input: string | URL) =>
    Promise.reject(new Error(`Unexpected external request: ${String(input)}`)),
  );
  vi.stubGlobal("fetch", upstream);
});

afterEach(() => vi.unstubAllGlobals());

function call(path: string, init?: RequestInit) {
  return worker.fetch(new Request(new URL(path, ORIGIN), init), env.env, testCtx());
}

function cookies(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

async function client(): Promise<string> {
  const response = await call("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Test agent",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
    }),
  });

  expect(response.status).toBe(201);
  const registered: Client = await response.json();

  return registered.client_id;
}

async function consent(scope = "mcp:read mcp:write", registeredClientId?: string) {
  const clientId = registeredClientId ?? (await client());
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));

  const challenge = btoa(String.fromCodePoint(...new Uint8Array(digest)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE,
    scope,
    state: "client-state",
  });

  const sessionCookie = signedCookie("123");
  const page = await call(`/authorize?${query.toString()}`, { headers: { cookie: sessionCookie } });
  expect(page.status).toBe(200);
  expect(page.headers.get("content-security-policy")).toContain("frame-ancestors");
  const html = await page.text();
  const handle = requiredTestValue(/name="handle" value="([^"]+)"/.exec(html))[1];

  return {
    clientId,
    verifier,
    handle,
    sessionCookie,
    cookie: `${sessionCookie}; ${cookies(page)}`,
    html,
  };
}

async function authorize(
  scope = "mcp:read mcp:write",
  clientId?: string,
  approvedScope = scope,
): Promise<Authorization> {
  const started = await consent(scope, clientId);
  const form = new URLSearchParams({ handle: started.handle, decision: "allow" });

  for (const item of approvedScope.split(" ")) {
    form.append("scope", item);
  }

  const approved = await call("/authorize", {
    method: "POST",
    headers: { cookie: started.cookie },
    body: form,
  });

  expect(approved.status).toBe(302);
  const callback = approved;

  expect(callback.status).toBe(302);
  const redirected = new URL(requiredTestValue(callback.headers.get("location")));
  expect(redirected.origin + redirected.pathname).toBe(REDIRECT);
  expect(redirected.searchParams.get("state")).toBe("client-state");
  expect(redirected.searchParams.get("code")).toBeTruthy();

  return { clientId: started.clientId, verifier: started.verifier, callback };
}

function exchange(authorization: Authorization, overrides: Record<string, string> = {}) {
  return call("/oauth/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: authorization.clientId,
      redirect_uri: REDIRECT,
      code: requiredTestValue(
        new URL(requiredTestValue(authorization.callback.headers.get("location"))).searchParams.get(
          "code",
        ),
      ),
      code_verifier: authorization.verifier,
      resource: RESOURCE,
      ...overrides,
    }),
  });
}

async function tokens(scope = "mcp:read mcp:write") {
  const auth = await authorize(scope);
  const response = await exchange(auth);
  expect(response.status).toBe(200);

  return { auth, tokens: tokensSchema.parse(await response.json()) satisfies Tokens };
}

function rpc(token: string, method: string, params: Record<string, JsonInput> = {}) {
  const headers = new Headers({
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    accept: "application/json",
    "mcp-protocol-version": VERSION,
    "mcp-method": method,
  });

  const requestName = z.string().safeParse(params.name);

  if (requestName.success) {
    headers.set("mcp-name", requestName.data);
  }

  return call("/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": VERSION,
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
        },
      },
    }),
  });
}

async function rpcBody(response: Response): Promise<RpcResult> {
  const text = await response.text();

  const frame = text
    .split("\n")
    .find((line) => line.startsWith("data: "))
    ?.slice(6);

  return rpcResultSchema.parse(JSON.parse(frame ?? text)) satisfies RpcResult;
}

describe("OAuth authorization", () => {
  it("publishes the authorization server metadata reached through resource discovery", async () => {
    const resource = await call(RESOURCE_METADATA);
    expect(resource.status).toBe(200);
    const metadata = jsonObjectSchema.parse(await resource.json());
    expect(metadata).toMatchObject({
      resource: RESOURCE,
      authorization_servers: [ORIGIN],
      bearer_methods_supported: ["header"],
      scopes_supported: ["mcp:read", "mcp:write"],
    });

    const issuer = z.array(z.string()).parse(metadata.authorization_servers)[0];
    const server = await call(`${issuer}/.well-known/oauth-authorization-server`);
    expect(server.status).toBe(200);
    const serverMetadata = jsonObjectSchema.parse(await server.json());
    expect(serverMetadata).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/authorize`,
      token_endpoint: `${ORIGIN}/oauth/token`,
      registration_endpoint: `${ORIGIN}/oauth/register`,
      code_challenge_methods_supported: ["S256"],
      scopes_supported: ["mcp:read", "mcp:write"],
    });
    expect(serverMetadata.grant_types_supported).toContain("authorization_code");
    expect(serverMetadata.grant_types_supported).toContain("refresh_token");
    expect(upstream).not.toHaveBeenCalled();
  });

  it("challenges an unrecognized bearer token as invalid", async () => {
    const response = await rpc("invalid-token", "events/list");
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
    expect(response.headers.get("WWW-Authenticate")).toContain(
      `resource_metadata="${RESOURCE_METADATA}"`,
    );
    expect(response.headers.get("WWW-Authenticate")).toContain('scope="mcp:read mcp:write"');
  });

  it("gives grants only to shared Auth users", () => {
    expect(sharedAuthOwner(encodeURIComponent("auth:123"))).toBe(true);
    expect(sharedAuthOwner(encodeURIComponent("auth:"))).toBe(false);
    expect(sharedAuthOwner(encodeURIComponent("github:123"))).toBe(false);
    expect(sharedAuthOwner("auth:123")).toBe(false);
  });

  it("challenges an expired issued token and accepts a refreshed token without upstream Auth", async () => {
    const auth = await authorize();
    const issued = await exchange(auth);
    expect(issued.status).toBe(200);

    const { access_token, refresh_token, expires_in } = tokensSchema
      .extend({ expires_in: z.number().int().positive() })
      .parse(await issued.json());

    expect((await rpc(access_token, "events/list")).status).toBe(200);

    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + (expires_in + 1) * 1000);

    try {
      const expired = await rpc(access_token, "events/list");
      expect(expired.status).toBe(401);
      expect(expired.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
      expect(expired.headers.get("WWW-Authenticate")).toContain(
        `resource_metadata="${RESOURCE_METADATA}"`,
      );
      expect(expired.headers.get("WWW-Authenticate")).toContain('scope="mcp:read mcp:write"');

      const refresh = await call("/oauth/token", {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: auth.clientId,
          refresh_token,
          resource: RESOURCE,
        }),
      });

      expect(refresh.status).toBe(200);
      const replacement = tokensSchema.parse(await refresh.json());
      expect((await rpc(replacement.access_token, "events/list")).status).toBe(200);
      expect(upstream).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it("completes consent, Auth session, token exchange and authenticated event discovery", async () => {
    const { tokens: issued } = await tokens();

    expect(issued.access_token).not.toBe("upstream-upstream-token");
    expect(issued.access_token.startsWith("auth%3A123:")).toBe(true);
    const response = await rpc(issued.access_token, "events/list");
    expect(response.status).toBe(200);
    expect((await rpcBody(response)).result?.events).toHaveLength(3);
    expect(JSON.stringify([...env.kv.values.values()])).not.toContain("upstream-upstream-token");
    const discovery = await rpc(issued.access_token, "server/discover");
    expect((await rpcBody(discovery)).result?.capabilities?.events).toEqual({});
  });

  it("stops persisted webhook subscriptions after a real OAuth grant revocation", async () => {
    const { auth, tokens: issued } = await tokens();
    const diagram = await createDiagram(env.env, "Watched", undefined, "auth%3A123");
    const deliveries: string[] = [];
    const originalFetch = requiredTestValue(upstream.getMockImplementation());
    upstream.mockImplementation((input: string | URL, init?: RequestInit) => {
      return promiseResult(() => {
        const url = new URL(input);

        if (url.hostname === "cloudflare-dns.com") {
          return Response.json({ Status: 0, TC: false, Answer: [{ type: 1, data: "8.8.8.8" }] });
        }

        if (url.hostname === "receiver.example.com") {
          const body = jsonObjectSchema.parse(JSON.parse(z.string().parse(init?.body)));

          if (body.type === "verification") {
            return Response.json({ challenge: body.challenge });
          }

          deliveries.push(z.string().parse(init?.body));

          return new Response(null, { status: 204 });
        }

        return originalFetch(input, init);
      });
    });

    const subscription = await rpc(issued.access_token, "events/subscribe", {
      name: "diagram.renamed",
      arguments: { diagram: diagramUrl(ORIGIN, diagram.id) },
      delivery: {
        mode: "webhook",
        url: "https://receiver.example.com/events",
        secret: `whsec_${btoa("0123456789abcdef01234567")}`,
      },
    });

    expect((await rpcBody(subscription)).error).toBeUndefined();
    expect(env.db.count("mcp_event_subscriptions")).toBe(1);
    await deliverDiagramEvent(env.env, diagram.id, "diagram.renamed", {
      diagram_id: diagram.id,
      name: "Before",
    });
    expect(deliveries).toHaveLength(1);

    const revoke = await call("/oauth/token", {
      method: "POST",
      body: new URLSearchParams({
        token: issued.refresh_token,
        token_type_hint: "refresh_token",
        client_id: auth.clientId,
      }),
    });

    expect(revoke.status).toBe(200);
    await deliverDiagramEvent(env.env, diagram.id, "diagram.renamed", {
      diagram_id: diagram.id,
      name: "After",
    });
    expect(deliveries).toHaveLength(1);
    expect(env.db.count("mcp_event_subscriptions")).toBe(0);
  });

  it("requires read access even if a token has write access", async () => {
    const { tokens: issued } = await tokens("mcp:write");
    const response = await rpc(issued.access_token, "events/list");
    expect(response.status).toBe(403);
    const challenge = requiredTestValue(response.headers.get("WWW-Authenticate"));
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain('error="insufficient_scope"');
    expect(challenge).toContain('scope="mcp:read"');
    expect(challenge).toContain(`resource_metadata="${RESOURCE_METADATA}"`);
  });

  it("blocks a read-only client from writing until it reauthorizes with the challenged scopes", async () => {
    const { auth, tokens: issued } = await tokens("mcp:read");
    expect((await rpc(issued.access_token, "events/list")).status).toBe(200);

    const write = {
      name: "create_diagram",
      arguments: { name: "Scope upgrade" },
    };

    const response = await rpc(issued.access_token, "tools/call", write);

    expect(response.status).toBe(403);
    const challenge = requiredTestValue(response.headers.get("WWW-Authenticate"));
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain('error="insufficient_scope"');
    expect(challenge).toContain('scope="mcp:read mcp:write"');
    expect(challenge).toContain(`resource_metadata="${RESOURCE_METADATA}"`);
    expect(env.db.count("diagrams")).toBe(0);

    const metadataUrl = requiredTestValue(/resource_metadata="([^"]+)"/.exec(challenge))[1];
    expect((await call(metadataUrl)).status).toBe(200);

    const scope = requiredTestValue(/\bscope="([^"]+)"/.exec(challenge))[1];
    const upgraded = await authorize(scope, auth.clientId);
    const exchanged = await exchange(upgraded);
    expect(exchanged.status).toBe(200);

    const replacement = tokensSchema.parse(await exchanged.json());
    const retried = await rpc(replacement.access_token, "tools/call", write);
    expect(retried.status).toBe(200);
    expect(env.db.count("diagrams")).toBe(1);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("allows only an explicitly approved write grant to edit the disposable canvas", async () => {
    const discovery = await call("/mcp");
    const challenge = requiredTestValue(discovery.headers.get("WWW-Authenticate"));
    const requested = requiredTestValue(/\bscope="([^"]+)"/.exec(challenge))[1];
    const consentPage = await consent(requested);
    expect(consentPage.html).toContain('value="mcp:read" checked');
    expect(consentPage.html).toContain('value="mcp:write" />');
    const read = await authorize(requested, consentPage.clientId, "mcp:read");
    const readToken = tokensSchema.parse(await (await exchange(read)).json()).access_token;
    const write = await authorize(requested);
    const writeToken = tokensSchema.parse(await (await exchange(write)).json()).access_token;

    const board = await createDiagram(env.env, "Disposable OAuth canvas", undefined, "auth%3A123");
    const { ctx, addWs } = makeRoomCtx();
    const room = new DiagramRoom(ctx, env.env);
    await room.init(board.id, board.name);
    env.rooms.set(board.id, room);
    const tab = makeWs();
    addWs(tab);
    const diagram = diagramUrl(ORIGIN, board.id);

    const patch = {
      name: "apply_patch",
      arguments: { diagram, ops: [{ op: "add_node", label: "OAuth test node" }] },
    };

    const mermaid = {
      name: "import_mermaid",
      arguments: { diagram, source: "flowchart LR; A --> B" },
    };

    const scene = { name: "get_scene", arguments: { diagram, format: "raw" } };

    const toolResult = z.object({
      result: z.object({ structuredContent: z.record(z.string(), z.unknown()) }),
    });

    expect(
      (await rpc(readToken, "tools/call", { name: "join_session", arguments: { diagram } })).status,
    ).toBe(200);
    expect(
      toolResult.parse(await rpcBody(await rpc(readToken, "tools/call", scene))).result
        .structuredContent.elements,
    ).toEqual([]);

    const denied = await Promise.all(
      [patch, mermaid].map((tool) => rpc(readToken, "tools/call", tool)),
    );

    for (const response of denied) {
      expect(response.status).toBe(403);
      expect(response.headers.get("WWW-Authenticate")).toContain('error="insufficient_scope"');
    }

    expect(await room.getRaw()).toEqual([]);

    const patched = toolResult.parse(await rpcBody(await rpc(writeToken, "tools/call", patch)));
    expect(patched.result.structuredContent.changed).toBeGreaterThan(0);
    const elements = await room.getRaw();
    const imported = rpc(writeToken, "tools/call", mermaid);

    const tabRequest = await vi.waitFor(() => {
      const wire = tab.sent
        .map((message) =>
          z
            .object({
              method: z.string(),
              reqId: z.string(),
              params: z.unknown(),
            })
            .safeParse(JSON.parse(message)),
        )
        .find((result) => result.success && result.data.method === "mermaid");

      return requiredTestValue(wire?.data);
    });

    expect(tabRequest.params).toEqual({ source: mermaid.arguments.source });
    await room.webSocketMessage(
      tab,
      JSON.stringify({
        type: "rpc_result",
        reqId: tabRequest.reqId,
        ok: true,
        data: { elements: [{ ...elements[0], id: "imported-mermaid-node", boundElements: null }] },
      }),
    );
    const result = toolResult.parse(await rpcBody(await imported));
    expect(result.result.structuredContent.added).toBeGreaterThan(0);
    expect((await room.getRaw()).map((element) => element.id)).toContain("imported-mermaid-node");
    const after = await rpc(readToken, "tools/call", scene);
    expect((await rpcBody(after)).result).toBeDefined();
    expect((await rpc(readToken, "tools/call", patch)).status).toBe(403);
  });

  it("cannot grant write by adding it to a read-only consent form", async () => {
    const auth = await authorize("mcp:read", undefined, "mcp:read mcp:write");

    const issued = tokensSchema.parse(await (await exchange(auth)).json());

    const response = await rpc(issued.access_token, "tools/call", {
      name: "create_diagram",
      arguments: { name: "Unrequested write" },
    });

    expect(response.status).toBe(403);
    expect(env.db.count("diagrams")).toBe(0);
  });

  it("rejects an incorrect PKCE verifier and never redeems an authorization code twice", async () => {
    const auth = await authorize();
    const bad = await exchange(auth, { code_verifier: "wrong" });
    expect(bad.status).toBe(400);
    const error: TokenError = await bad.json();
    expect(error.error).toBe("invalid_grant");
    expect((await exchange(auth)).status).toBe(200);
    expect((await exchange(auth)).status).toBe(400);
  });

  it("rejects a token request for a different protected resource", async () => {
    const auth = await authorize();
    const bad = await exchange(auth, { resource: "https://other.example/mcp" });
    expect(bad.status).toBe(400);
  });

  it("refreshes tokens and revokes the installation through the advertised endpoint", async () => {
    const { auth, tokens: issued } = await tokens();

    const refreshed = await call("/oauth/token", {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: auth.clientId,
        refresh_token: issued.refresh_token,
        resource: RESOURCE,
      }),
    });

    expect(refreshed.status).toBe(200);
    const replacement = tokensSchema.parse(await refreshed.json()) satisfies Tokens;
    expect((await rpc(replacement.access_token, "events/list")).status).toBe(200);

    const revoked = await call("/oauth/token", {
      method: "POST",
      body: new URLSearchParams({
        token: replacement.refresh_token,
        token_type_hint: "refresh_token",
        client_id: auth.clientId,
      }),
    });

    expect(revoked.status).toBe(200);
    const rejected = await rpc(replacement.access_token, "events/list");
    expect(rejected.status).toBe(401);
    expect(rejected.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
  });

  it("rejects approval after switching accounts in the same browser", async () => {
    const started = await consent();

    const response = await call("/authorize", {
      method: "POST",
      headers: {
        cookie: started.cookie.replace(started.sessionCookie, signedCookie("456")),
      },
      body: new URLSearchParams({ handle: started.handle, decision: "allow", scope: "mcp:read" }),
    });

    expect(response.status).toBe(403);
    expect(response.headers.has("location")).toBe(false);
  });

  it("rejects approval without a signed-in session", async () => {
    const started = await consent();

    const response = await call("/authorize", {
      method: "POST",
      body: new URLSearchParams({ handle: started.handle, decision: "allow", scope: "mcp:read" }),
    });

    expect(response.status).toBe(401);
  });

  it("rejects a consent POST without its browser binding cookie", async () => {
    const started = await consent();

    const response = await call("/authorize", {
      method: "POST",
      headers: { cookie: started.sessionCookie },
      body: new URLSearchParams({
        handle: started.handle,
        decision: "allow",
        scope: "mcp:read",
      }),
    });

    expect(response.status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("denies consent without contacting Auth", async () => {
    const started = await consent();

    const response = await call("/authorize", {
      method: "POST",
      headers: { cookie: started.cookie },
      body: new URLSearchParams({ handle: started.handle, decision: "deny" }),
    });

    expect(response.status).toBe(302);
    expect(
      new URL(requiredTestValue(response.headers.get("location"))).searchParams.get("error"),
    ).toBe("access_denied");
    expect(upstream).not.toHaveBeenCalled();
  });

  it("rejects forged upstream state and unsupported route methods", async () => {
    expect((await call("/api/auth/callback/sidequest?state=forged&code=attacker")).status).toBe(
      400,
    );
    expect(
      (await call("/api/auth/callback/sidequest", { method: "POST", headers: { Origin: ORIGIN } }))
        .status,
    ).toBe(405);
    expect((await call("/authorize", { method: "PUT" })).status).toBe(405);
    expect(upstream).not.toHaveBeenCalled();
  });
});
