// Outbound calls in the real Workers runtime. Node's fetch accepts options that workerd
// rejects, so the other suites cannot show that these requests are ever sent.
import type { Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sha256 } from "@/shared/identity.ts";
import { AUTH_ISSUER } from "@/worker/upstream-auth.ts";
import { authServer } from "@test/helpers/auth-server.ts";
import { requiredTestValue } from "@test/helpers/required-test-value.ts";
import {
  createdSchema,
  eventBodySchema,
  rpcReplySchema,
  tokensSchema,
  withClientIdSchema,
} from "@test/helpers/response-schemas.ts";
import { workersRuntime } from "@test/helpers/workers-runtime.ts";

const ORIGIN = "https://design.example";

const USER_INFO = `${AUTH_ISSUER}/oauth2/userinfo`;

const DNS = "https://cloudflare-dns.com/dns-query";

const RECEIVER = "https://receiver.example.com/";

const ELSEWHERE = "https://elsewhere.example/";

const MCP_VERSION = "2026-07-28";

/** A request that left the Worker. */
type Sent = { url: string; body: string };

type SentInit = { headers: Headers; body: string };

let runtime: Miniflare;

let auth: Awaited<ReturnType<typeof authServer>>;

/** The upstream that currently answers with a redirect to ELSEWHERE. */
let redirecting: string | undefined;

let sent: Sent[] = [];

function sentTo(url: string) {
  return sent.filter((request) => request.url.startsWith(url));
}

/** The names carried by the rename events sent to `url`. */
function renamesSentTo(url: string) {
  return sentTo(url)
    .map((request) => eventBodySchema.parse(JSON.parse(request.body)))
    .filter((body) => body.name === "diagram.renamed")
    .map((body) => body.data?.name);
}

async function answer(url: string, init: SentInit): Promise<Response> {
  if (url.startsWith(DNS)) {
    return Response.json({ Status: 0, Answer: [{ type: 1, data: "8.8.8.8" }] });
  }

  if (url.startsWith(RECEIVER)) {
    const { challenge } = eventBodySchema.parse(JSON.parse(init.body));

    return Response.json({ challenge });
  }

  const response = await auth.upstream(url, init);

  return response;
}

beforeAll(async () => {
  auth = await authServer();
  runtime = await workersRuntime((url, init) => {
    sent.push({ url, body: init.body });

    // A followed redirect gets the answer that would have been accepted without one.
    if (url.startsWith(ELSEWHERE)) {
      return answer(requiredTestValue(new URL(url).searchParams.get("from")), init);
    }

    if (redirecting && url.startsWith(redirecting)) {
      const target = `${ELSEWHERE}?${new URLSearchParams({ from: url }).toString()}`;

      // 307 repeats the method and body, so a followed webhook would carry its payload.
      return Promise.resolve(new Response(null, { status: 307, headers: { Location: target } }));
    }

    return answer(url, init);
  });
}, 60_000);

afterAll(() => runtime.dispose());

beforeEach(() => {
  sent = [];
  redirecting = undefined;
});

type Call = { method?: string; headers?: Record<string, string>; body?: string };

function call(path: string, init: Call = {}) {
  return runtime.dispatchFetch(new URL(path, ORIGIN).href, { ...init, redirect: "manual" });
}

type RuntimeReply = Awaited<ReturnType<typeof call>>;

function cookies(response: RuntimeReply) {
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
}

function location(response: RuntimeReply) {
  return new URL(requiredTestValue(response.headers.get("Location")), ORIGIN);
}

async function signIn() {
  const login = await call("/api/auth/login");
  const destination = location(login);
  auth.authorize(destination);

  const query = new URLSearchParams({
    code: "test-code",
    state: requiredTestValue(destination.searchParams.get("state")),
    iss: AUTH_ISSUER,
  });

  return call(`/api/auth/callback/sidequest?${query.toString()}`, {
    headers: { Cookie: cookies(login) },
  });
}

function form(fields: Record<string, string>) {
  return {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  };
}

function json(cookie: string, body: Record<string, string>) {
  return {
    method: "POST",
    headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

/** Take an MCP client through consent and return its access token. */
async function accessToken(cookie: string) {
  const redirect = "https://client.example/callback";

  const registration = await call("/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Test agent",
      redirect_uris: [redirect],
      token_endpoint_auth_method: "none",
    }),
  });

  const { client_id } = withClientIdSchema.parse(await registration.json());
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));

  const query = new URLSearchParams({
    client_id,
    redirect_uri: redirect,
    response_type: "code",
    code_challenge: Buffer.from(digest).toString("base64url"),
    code_challenge_method: "S256",
    resource: `${ORIGIN}/mcp`,
    scope: "mcp:read",
    state: "client-state",
  });

  const page = await call(`/authorize?${query.toString()}`, { headers: { Cookie: cookie } });
  const handle = /name="handle" value="([^"]+)"/.exec(await page.text());

  const consent = form({
    handle: requiredTestValue(handle)[1],
    decision: "allow",
    scope: "mcp:read",
  });

  const approved = await call("/authorize", {
    ...consent,
    headers: { ...consent.headers, Origin: ORIGIN, Cookie: `${cookie}; ${cookies(page)}` },
  });

  const response = await call(
    "/oauth/token",
    form({
      grant_type: "authorization_code",
      client_id,
      redirect_uri: redirect,
      code: requiredTestValue(location(approved).searchParams.get("code")),
      code_verifier: verifier,
      resource: `${ORIGIN}/mcp`,
    }),
  );

  return tokensSchema.parse(await response.json()).access_token;
}

describe("shared Auth sign-in", () => {
  it("signs the user in", async () => {
    const callback = await signIn();
    expect(callback.status).toBe(302);

    const library = await call("/api/diagrams", { headers: { Cookie: cookies(callback) } });
    expect(library.status).toBe(200);
  });

  it("refuses a redirecting UserInfo response without following it", async () => {
    redirecting = USER_INFO;
    const callback = await signIn();
    expect(callback.status).toBeGreaterThanOrEqual(400);
    expect(sentTo(USER_INFO)).toHaveLength(1);
    expect(sentTo(ELSEWHERE)).toHaveLength(0);

    const library = await call("/api/diagrams", { headers: { Cookie: cookies(callback) } });
    expect(library.status).toBe(401);
  });
});

describe("event webhooks", () => {
  let cookie: string;
  let token: string;

  beforeAll(async () => {
    redirecting = undefined;
    cookie = cookies(await signIn());
    token = await accessToken(cookie);
  });

  async function board() {
    const response = await call("/api/diagrams", json(cookie, { name: "Board" }));

    return createdSchema.parse(await response.json());
  }

  function rename(id: string, name: string) {
    return call(`/api/d/${id}/rename`, json(cookie, { name }));
  }

  async function subscribe(link: string) {
    const params = {
      name: "diagram.renamed",
      arguments: { diagram: link },
      delivery: {
        mode: "webhook",
        // Verified callbacks are remembered, so each subscription needs its own.
        url: `${RECEIVER}${await sha256(link)}`,
        secret: `whsec_${btoa("0123456789abcdef01234567")}`,
      },
      _meta: {
        "io.modelcontextprotocol/protocolVersion": MCP_VERSION,
        "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
      },
    };

    const response = await call("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "MCP-Protocol-Version": MCP_VERSION,
        "MCP-Method": "events/subscribe",
        "MCP-Name": params.name,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "events/subscribe", params }),
    });

    const text = await response.text();
    const frame = text.split("\n").find((line) => line.startsWith("data: "));

    return rpcReplySchema.parse(JSON.parse(frame?.slice("data: ".length) ?? text));
  }

  const challengeFailed = { error: { data: { reason: "challenge_failed" } } };

  it("verifies a callback and delivers an event to it", async () => {
    const { id, link } = await board();
    expect(await subscribe(link)).toHaveProperty("result.id");
    await rename(id, "Renamed");
    await vi.waitFor(() => expect(renamesSentTo(RECEIVER)).toEqual(["Renamed"]));
  });

  it("refuses a redirecting DNS answer without following it or calling the callback", async () => {
    const { link } = await board();
    redirecting = DNS;
    expect(await subscribe(link)).toMatchObject(challengeFailed);
    expect(sentTo(DNS)).toHaveLength(2); // A and AAAA
    expect(sentTo(ELSEWHERE)).toHaveLength(0);
    expect(sentTo(RECEIVER)).toHaveLength(0);
  });

  it("refuses a callback that redirects its verification challenge", async () => {
    const { link } = await board();
    redirecting = RECEIVER;
    expect(await subscribe(link)).toMatchObject(challengeFailed);
    expect(sentTo(RECEIVER)).toHaveLength(1);
    expect(sentTo(ELSEWHERE)).toHaveLength(0);
  });

  it("does not follow a redirect with an event", async () => {
    const { id, link } = await board();
    await subscribe(link);
    redirecting = RECEIVER;
    await rename(id, "Redirected");
    await vi.waitFor(() => expect(renamesSentTo(RECEIVER)).toEqual(["Redirected"]));

    // A followed redirect would have been sent before this later event.
    redirecting = undefined;
    await rename(id, "Delivered");
    await vi.waitFor(() => expect(renamesSentTo(RECEIVER)).toEqual(["Redirected", "Delivered"]));
    expect(sentTo(ELSEWHERE)).toHaveLength(0);
  });
});
