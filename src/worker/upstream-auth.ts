import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { decodeJwt } from "jose";
import { z } from "zod";

export const AUTH_ISSUER = "https://auth.aranlucas.workers.dev/api/auth";
export const PROVIDER = "sidequest";
const scopes = ["openid", "profile", "email"];

const profile = z.object({
  sub: z.string(),
  email: z.string().nullish(),
  email_verified: z.boolean().optional(),
  name: z.string().nullish(),
  picture: z.string().nullish(),
});

export function allowedSubjects(env: Env) {
  return new Set(
    env.AUTH_ALLOWED_SUBS?.split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );
}

export function upstream(env: Env) {
  return genericOAuth({
    config: [
      {
        providerId: PROVIDER,
        clientId: env.AUTH_CLIENT_ID ?? "",
        clientSecret: env.AUTH_CLIENT_SECRET,
        discoveryUrl: `${AUTH_ISSUER}/.well-known/openid-configuration`,
        authorizationUrl: `${AUTH_ISSUER}/oauth2/authorize`,
        tokenUrl: `${AUTH_ISSUER}/oauth2/token`,
        authentication: "basic",
        pkce: true,
        scopes,
        requireIdTokenVerification: true,
        disableProviderLogout: true,
        async getUserInfo(tokens) {
          // genericOAuth verifies a present ID token (including nonce) before this hook,
          // but would otherwise allow a UserInfo-only sign-in.
          if (
            !tokens.idToken ||
            !tokens.accessToken ||
            !scopes.every((scope) => tokens.scopes?.includes(scope))
          ) {
            return null;
          }

          const { sub, exp } = decodeJwt(tokens.idToken);

          if (!sub || !exp || !allowedSubjects(env).has(sub)) {
            return null;
          }

          const response = await fetch(`${AUTH_ISSUER}/oauth2/userinfo`, {
            headers: { Authorization: `Bearer ${tokens.accessToken}` },
            redirect: "error",
            signal: AbortSignal.timeout(10000),
          });

          if (!response.ok) {
            return null;
          }

          const user = profile.parse(await response.json());

          if (user.sub !== sub) {
            return null;
          }

          return {
            id: sub,
            sub,
            email: user.email?.trim() ? user.email : `${sub}@users.sidequest.invalid`,
            emailVerified: Boolean(user.email && user.email_verified),
            name: user.name ?? sub,
            image: user.picture ?? undefined,
          };
        },
      },
    ],
  });
}
