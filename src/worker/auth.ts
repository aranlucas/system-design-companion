import { betterAuth } from "better-auth";
import { HTTPException } from "hono/http-exception";
import { AUTH_ISSUER, PROVIDER, upstream, allowedSubjects } from "./upstream-auth.ts";

type AccountSubject = { accountId: string };

export function browserAuthConfigured(env: Env) {
  return Boolean(
    env.AUTH_CLIENT_ID?.trim() &&
    env.AUTH_CLIENT_SECRET?.trim() &&
    (env.BETTER_AUTH_SECRET?.trim().length ?? 0) >= 32 &&
    allowedSubjects(env).size,
  );
}

export function localAuth(request: Request, env: Env, login = false) {
  const url = new URL(request.url);

  if (!browserAuthConfigured(env) || url.protocol !== "https:") {
    throw new HTTPException(503, {
      message:
        "Sign-in requires HTTPS, Auth client credentials, BETTER_AUTH_SECRET and AUTH_ALLOWED_SUBS.",
    });
  }

  return betterAuth({
    baseURL: url.origin,
    secret: env.BETTER_AUTH_SECRET,
    database: env.DB,
    emailAndPassword: { enabled: false },
    account: {
      encryptOAuthTokens: true,
      accountLinking: { enabled: false, disableImplicitLinking: true },
    },
    session: { expiresIn: 7 * 24 * 60 * 60, disableSessionRefresh: true },
    advanced: { useSecureCookies: true },
    // Session reads and logout must not depend on upstream discovery.
    plugins: login ? [upstream(env)] : [],
    logger: { disabled: true },
  });
}

export async function loginAuth(request: Request, env: Env) {
  const auth = localAuth(request, env, true);
  const context = await auth.$context;
  const provider = context.socialProviders.find((item) => item.id === PROVIDER);
  const verification = provider?.idToken;

  if (
    provider?.issuer !== AUTH_ISSUER ||
    !verification ||
    !("issuer" in verification) ||
    verification.issuer !== AUTH_ISSUER ||
    !verification.algorithms?.includes("RS256")
  ) {
    throw new HTTPException(502, { message: "Unexpected Auth discovery metadata." });
  }

  // Narrow discovery's algorithm list on the request-local verifier before use.
  verification.algorithms = ["RS256"];

  return auth;
}

export async function browserUser(request: Request, env: Env) {
  if (
    !browserAuthConfigured(env) ||
    !request.headers.get("Cookie") ||
    new URL(request.url).protocol !== "https:"
  ) {
    return null;
  }

  const session = await localAuth(request, env).api.getSession({ headers: request.headers });

  if (!session) {
    return null;
  }

  const account = await env.DB.prepare(
    "SELECT accountId FROM account WHERE userId = ? AND providerId = ?",
  )
    .bind(session.user.id, PROVIDER)
    .first<AccountSubject>();

  return account && allowedSubjects(env).has(account.accountId)
    ? encodeURIComponent(`auth:${account.accountId}`)
    : null;
}
