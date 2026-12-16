import { readFileSync } from "node:fs";
import { SQLiteD1 } from "@test/helpers/sqlite-d1.ts";
import { d1Adapter } from "@test/helpers/d1-adapter.ts";

import { sha256 } from "@/shared/identity.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import worker from "@/worker/index.ts";

import { AUTH_ISSUER } from "@/worker/upstream-auth.ts";
import { authServer } from "@test/helpers/auth-server.ts";
import { makeEnv, testCtx } from "@test/helpers/fakes.ts";
import { requiredTestValue } from "@test/helpers/required-test-value.ts";

type AuthServer = Awaited<ReturnType<typeof authServer>>;

let db: SQLiteD1;
let server: AuthServer;

let env: ReturnType<typeof makeEnv>;

function request(path: string, cookie = "", method = "GET") {
  return worker.fetch(
    new Request(`https://design.example${path}`, {
      method,
      headers: { Cookie: cookie, Origin: "https://design.example" },
    }),
    env.env,
    testCtx(),
  );
}

function cookies(response: Response) {
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
}

async function start(route = "/api/auth/login") {
  const response = await request(route);
  expect(response.status).toBe(302);
  const destination = new URL(requiredTestValue(response.headers.get("Location")));
  server.authorize(destination);
  const path = `/api/auth/callback/sidequest?${new URLSearchParams({ code: "test-code", state: requiredTestValue(destination.searchParams.get("state")), iss: AUTH_ISSUER }).toString()}`;

  return { response, destination, path, cookie: cookies(response) };
}

beforeEach(async () => {
  env = makeEnv();
  db = new SQLiteD1();
  db.sql.exec(readFileSync("migrations/0001_better_auth.sql", "utf8"));
  env.env.DB = d1Adapter(db);
  env.env.BETTER_AUTH_SECRET = "test-only-long-secret-for-session-signatures";
  env.env.AUTH_CLIENT_ID = "test-client";
  env.env.AUTH_CLIENT_SECRET = "test-secret";
  server = await authServer();
  vi.stubGlobal("fetch", server.upstream);
});

afterEach(() => vi.unstubAllGlobals());

function expectEmpty() {
  for (const table of ["user", "session", "account"]) {
    expect(db.sql.prepare(`select * from ${table}`).all()).toEqual([]);
  }
}

describe("shared Auth sign-in", () => {
  it("rejects an RS384 signature even when discovery also advertises RS256", async () => {
    server = await authServer(AUTH_ISSUER, "RS384", ["RS256", "RS384"]);
    vi.stubGlobal("fetch", server.upstream);
    const login = await start();
    expect((await request(login.path, login.cookie)).status).toBe(502);
    expectEmpty();
  });

  it("uses the registered production HTTPS callback", async () => {
    const response = await worker.fetch(
      new Request("https://system-design-companion.aranlucas.workers.dev/api/auth/login"),
      env.env,
      testCtx(),
    );

    expect(
      new URL(requiredTestValue(response.headers.get("Location"))).searchParams.get("redirect_uri"),
    ).toBe("https://system-design-companion.aranlucas.workers.dev/api/auth/callback/sidequest");
  });

  it.each(["RS384", "ES256"])("rejects discovery advertising %s", async (alg) => {
    const other = await authServer(AUTH_ISSUER, alg);
    vi.stubGlobal("fetch", other.upstream);
    expect((await request("/api/auth/login")).status).toBeGreaterThanOrEqual(400);
    expectEmpty();
  });
  it.each(["missing ID token", "UserInfo mismatch", "missing scope"])(
    "rejects %s before persistence",
    async (reason) => {
      const login = await start();

      if (reason === "missing ID token") {
        server.options.missingId = true;
      }

      if (reason === "UserInfo mismatch") {
        server.options.profileSub = "456";
      }

      if (reason === "missing scope") {
        server.options.scope = "profile email";
      }

      expect((await request(login.path, login.cookie)).status).toBeGreaterThanOrEqual(400);
      expectEmpty();
      expect(
        server.upstream.mock.calls.some(([url]) =>
          (url instanceof Request ? url.url : url.toString()).endsWith("/userinfo"),
        ),
      ).toBe(reason === "UserInfo mismatch");
    },
  );
  it("fails closed without HTTPS or Auth credentials", async () => {
    expect(
      (await worker.fetch(new Request("http://design.example/api/auth/login"), env.env, testCtx()))
        .status,
    ).toBe(503);
    delete env.env.AUTH_CLIENT_ID;
    expect((await request("/api/auth/login")).status).toBe(503);
    expectEmpty();
  });
  it("lets any shared Auth user sign in", async () => {
    const login = await start();
    server.subject("789");
    server.options.profileSub = "789";
    const cookie = cookies(await request(login.path, login.cookie));
    expect((await request("/api/diagrams", cookie)).status).toBe(200);
    expect(db.sql.prepare("select accountId from account").all()).toEqual([{ accountId: "789" }]);
  });
  it("does not link different subjects with the same email", async () => {
    server.options.email = "shared@example.test";
    const first = await start();
    const cookie = cookies(await request(first.path, first.cookie));
    expect((await request("/api/diagrams", cookie)).status).toBe(200);
    const second = await start();
    server.subject("456");
    server.options.profileSub = "456";
    expect((await request(second.path, second.cookie)).status).toBeGreaterThanOrEqual(400);
    expect(db.sql.prepare("select accountId from account").all()).toEqual([{ accountId: "123" }]);
  });
  it.each(["https://auth.aranlucas.workers.dev:443/api/auth", `${AUTH_ISSUER}/`])(
    "rejects discovery with non-exact issuer %s",
    async (issuer) => {
      const other = await authServer(issuer);
      vi.stubGlobal("fetch", other.upstream);
      const response = await request("/api/auth/login");
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.headers.has("Location")).toBe(false);
      expect(response.headers.has("Set-Cookie")).toBe(false);
    },
  );

  it("resumes a diagram without the legacy key or an external redirect", async () => {
    const login = await start("/d/abcdefgh?k=old&return=//evil.example");
    const response = await request(login.path, login.cookie);
    expect(response.headers.get("Location")).toBe("/d/abcdefgh");
  });

  it("uses OIDC PKCE, verifies a signed identity, creates a private session and logs out", async () => {
    const login = await start();
    expect(login.destination.searchParams.get("nonce")).toBeTruthy();
    expect(login.destination.origin).toBe("https://auth.aranlucas.workers.dev");
    expect(login.destination.searchParams.get("scope")).toBe("openid profile email");
    expect(login.destination.searchParams.get("code_challenge_method")).toBe("S256");
    expect(login.destination.searchParams.get("redirect_uri")).toBe(
      "https://design.example/api/auth/callback/sidequest",
    );
    expect(login.destination.searchParams.has("client_secret")).toBe(false);
    expect((await request(login.path)).status).toBe(400);
    const response = await request(login.path, login.cookie);
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/");
    const cookie = cookies(response);
    expect(cookie).toContain("__Secure-better-auth.session_token=");
    expect(response.headers.get("Set-Cookie")).toContain("HttpOnly; Secure; SameSite=Lax");
    expect(response.headers.get("Set-Cookie")).toContain("Secure");
    expect((await request("/api/diagrams", cookie)).status).toBe(200);

    const tokenRequest = requiredTestValue(
      server.upstream.mock.calls.find(([input]) =>
        (input instanceof Request ? input.url : input.toString()).endsWith("/oauth2/token"),
      ),
    );

    const body = new URLSearchParams(
      z.union([z.string(), z.instanceof(URLSearchParams)]).parse(tokenRequest[1]?.body),
    );

    expect(body.get("code_verifier")).toBeTruthy();
    expect(body.get("redirect_uri")).toBe("https://design.example/api/auth/callback/sidequest");
    expect(new Headers(tokenRequest[1]?.headers).get("Authorization")).toBe(
      `Basic ${btoa("test-client:test-secret")}`,
    );
    const stored = JSON.stringify(db.sql.prepare("SELECT * FROM account").all());
    expect(stored).toContain('"accountId":"123"');
    expect(db.sql.prepare("select email from user").get()?.email).toBe(
      "123@users.sidequest.invalid",
    );
    expect(stored).not.toContain("upstream-token");
    expect((await request(login.path, login.cookie)).status).toBe(400);
    expect((await request("/api/auth/logout", cookie, "POST")).status).toBe(204);
    expect((await request("/api/diagrams", cookie)).status).toBe(401);
  });

  it("rejects an expired Better Auth session", async () => {
    const login = await start();
    const cookie = cookies(await request(login.path, login.cookie));
    expect((await request("/api/diagrams", cookie)).status).toBe(200);
    db.sql.exec("UPDATE session SET expiresAt='2000-01-01T00:00:00.000Z'");
    expect((await request("/api/diagrams", cookie)).status).toBe(401);
  });
  it.each(["issuer", "audience", "nonce", "expiry", "signature"])(
    "rejects an invalid ID token %s",
    async (field) => {
      const login = await start();

      if (field === "issuer") {
        server.overrideClaims({ iss: "https://attacker.example" });
      }

      if (field === "audience") {
        server.overrideClaims({ aud: "another-client" });
      }

      if (field === "nonce") {
        server.overrideClaims({ nonce: "attacker" });
      }

      if (field === "expiry") {
        server.overrideClaims({ exp: 1 });
      }

      if (field === "signature") {
        server.corruptSignature();
      }

      const response = await request(login.path, login.cookie);
      expect(response.status).toBe(502);
      expect(response.headers.get("Set-Cookie")).toBeNull();
      expectEmpty();
    },
  );

  it("rejects wrong state, expired logins, and cancelled sign-in without exchanging a code", async () => {
    const login = await start();

    expect(
      (await request(login.path.replace(/state=[^&]+/, "state=forged"), login.cookie)).status,
    ).toBe(400);
    const cancelled = await request(login.path + "&error=access_denied", login.cookie);
    expect(cancelled.status).toBe(302);
    expect(cancelled.headers.get("Location")).toBe("/?signin=cancelled");
    expect(
      server.upstream.mock.calls.every(([url]) =>
        (url instanceof Request ? url.url : url.toString()).endsWith("openid-configuration"),
      ),
    ).toBe(true);
    const expired = await start();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 601_000);

    try {
      expect((await request(expired.path, expired.cookie)).status).toBe(400);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("resumes the original MCP authorization after Auth sign-in", async () => {
    const registered = await worker.fetch(
      new Request("https://design.example/oauth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "Agent",
          redirect_uris: ["https://client.example/callback"],
          token_endpoint_auth_method: "none",
        }),
      }),
      env.env,
      testCtx(),
    );

    const client = z.object({ client_id: z.string() }).parse(await registered.json());
    const path = `/authorize?${new URLSearchParams({ client_id: client.client_id, redirect_uri: "https://client.example/callback", response_type: "code", resource: "https://design.example/mcp", scope: "mcp:read", state: "agent-state", code_challenge: await sha256("verifier"), code_challenge_method: "S256" }).toString()}`;
    const login = await request(path);
    expect(login.status).toBe(302);
    const destination = new URL(requiredTestValue(login.headers.get("Location")));
    server.authorize(destination);
    const callback = `/api/auth/callback/sidequest?${new URLSearchParams({ state: requiredTestValue(destination.searchParams.get("state")), code: "test-code", iss: AUTH_ISSUER }).toString()}`;
    const signedIn = await request(callback, cookies(login));
    expect(signedIn.headers.get("Location")).toBe(path);
    const consent = await request(path, cookies(signedIn));
    expect(consent.status).toBe(200);
    expect(await consent.text()).toContain('name="handle"');
  });
});
