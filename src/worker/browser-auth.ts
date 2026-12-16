import { browserUser, browserAuthConfigured, localAuth, loginAuth } from "./auth.ts";
import { PROVIDER } from "./upstream-auth.ts";
import { AUTHORIZE_ENDPOINT } from "./oauth-paths.ts";

import { HTTPException } from "hono/http-exception";

import { takeBudget } from "./request-limits.ts";

export { browserUser, browserAuthConfigured };

/** Only diagram pages, the homepage and our MCP consent route can be resumed after sign-in. */
function loginDestination(request: Request, returnTo: string): string {
  if (/^\/d\/[A-Za-z0-9_-]+$/.test(returnTo)) {
    return returnTo;
  }

  if (!returnTo.startsWith("/") || returnTo.startsWith("//") || returnTo.includes("\\")) {
    return "/";
  }

  const url = new URL(returnTo, request.url);

  return url.origin === new URL(request.url).origin && url.pathname === AUTHORIZE_ENDPOINT
    ? url.pathname + url.search
    : "/";
}

export async function requireBrowserUser(request: Request, env: Env) {
  const user = await browserUser(request, env);

  if (!user) {
    throw new HTTPException(401, { message: "Sign in to manage your diagrams." });
  }

  return user;
}

/** Cookie-authenticated mutations must originate from our own page. */
export function requireSameOrigin(request: Request) {
  if (request.headers.get("Origin") !== new URL(request.url).origin) {
    throw new HTTPException(403, { message: "A same-origin request is required." });
  }
}

export async function browserLogin(request: Request, env: Env, returnTo = "/"): Promise<Response> {
  if (!browserAuthConfigured(env)) {
    throw new HTTPException(503, { message: "Auth sign-in is not configured." });
  }

  await takeBudget(
    env,
    `browser-login:${request.headers.get("CF-Connecting-IP") ?? "unknown"}`,
    20,
  );
  const auth = await loginAuth(request, env);

  const { headers, response } = await auth.api.signInSocial({
    body: { provider: PROVIDER, callbackURL: loginDestination(request, returnTo) },
    headers: request.headers,
    returnHeaders: true,
  });

  if (!response.url) {
    throw new HTTPException(502, { message: "Sign-in failed." });
  }

  headers.set("Location", response.url);
  headers.set("Cache-Control", "no-store");

  return new Response(null, { status: 302, headers });
}

export async function browserCallback(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") {
    throw new HTTPException(405, { message: "Use GET for the sign-in callback." });
  }

  if (!request.headers.get("cookie")) {
    throw new HTTPException(400, { message: "Missing sign-in state." });
  }

  const auth = await loginAuth(request, env);
  const response = await auth.handler(request);
  const location = response.headers.get("Location");

  if (location?.startsWith("/")) {
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");

    return new Response(null, { status: 302, headers });
  }

  const error = location && new URL(location, request.url).searchParams.get("error");

  if (error === "access_denied") {
    return new Response(null, {
      status: 302,
      headers: { Location: "/?signin=cancelled", "Cache-Control": "no-store" },
    });
  }

  throw new HTTPException(error?.includes("state") ? 400 : 502, {
    message: "Sign-in failed. Please try again.",
  });
}

export async function browserLogout(request: Request, env: Env): Promise<Response> {
  requireSameOrigin(request);

  const headers = browserAuthConfigured(env)
    ? (await localAuth(request, env).api.signOut({ headers: request.headers, returnHeaders: true }))
        .headers
    : new Headers();

  headers.set("Cache-Control", "no-store");

  if (env.LWC_SECRET) {
    const { chatgptAuth } = await import("./chatgpt.ts");
    const url = new URL("/api/chatgpt/logout", request.url);

    const response = await chatgptAuth(env).handler(
      new Request(url, { method: "POST", headers: request.headers }),
    );

    for (const value of response.headers.getSetCookie()) {
      headers.append("Set-Cookie", value);
    }
  }

  return new Response(null, {
    status: 204,
    headers,
  });
}
