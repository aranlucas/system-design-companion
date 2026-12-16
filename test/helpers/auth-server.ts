import { z } from "zod";
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { vi } from "vitest";
import { AUTH_ISSUER } from "@/worker/upstream-auth.ts";

export type AuthFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** A real signing key lets the OIDC client verify signatures rather than bypassing validation. */
export async function authServer(issuer = AUTH_ISSUER, alg = "RS256", advertised = [alg]) {
  const keys = await generateKeyPair(alg);

  const publicKey = {
    ...(await exportJWK(keys.publicKey)),
    kid: "test-auth-key",
    alg,
    use: "sig",
  };

  const options = { missingId: false, profileSub: "123", scope: "openid profile email", email: "" };
  let nonce = "";
  let claims: JWTPayload = {};
  let subject = "123";
  let invalidSignature = false;
  const wrongKeys = await generateKeyPair(alg);

  const upstream = vi.fn<AuthFetch>(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);

    if (url === `${AUTH_ISSUER}/.well-known/openid-configuration`) {
      return Response.json({
        issuer,
        authorization_endpoint: `${AUTH_ISSUER}/oauth2/authorize`,
        userinfo_endpoint: `${AUTH_ISSUER}/oauth2/userinfo`,
        token_endpoint: `${AUTH_ISSUER}/oauth2/token`,
        jwks_uri: `${AUTH_ISSUER}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: advertised,
        authorization_response_iss_parameter_supported: true,
      });
    }

    if (url === `${AUTH_ISSUER}/oauth2/userinfo`) {
      if (new Headers(init?.headers).get("Authorization") !== "Bearer upstream-token") {
        return new Response(null, { status: 401 });
      }

      return Response.json({
        sub: options.profileSub,
        email: options.email || undefined,
        email_verified: Boolean(options.email),
        name: "Test User",
      });
    }

    if (url === `${AUTH_ISSUER}/jwks`) {
      return Response.json({ keys: [publicKey] });
    }

    if (url === `${AUTH_ISSUER}/oauth2/token`) {
      const auth = new Headers(init?.headers).get("Authorization");

      if (
        auth !== `Basic ${btoa("test-client:test-secret")}` ||
        new URLSearchParams(
          z.union([z.string(), z.instanceof(URLSearchParams)]).parse(init?.body),
        ).has("client_secret")
      ) {
        return Response.json({ error: "invalid_client" }, { status: 401 });
      }

      const idToken = await new SignJWT({
        nonce,
        auth_time: Math.floor(Date.now() / 1000),
        acr: "urn:test",
        at_hash: "mock-hash",
        ...claims,
      })
        .setProtectedHeader({ alg, kid: "test-auth-key" })
        .setIssuer(claims.iss ?? issuer)
        .setAudience(String(claims.aud ?? "test-client"))
        .setSubject(subject)
        .setIssuedAt()
        .setExpirationTime(claims.exp ?? "5m")
        .sign(invalidSignature ? wrongKeys.privateKey : keys.privateKey);

      return Response.json({
        access_token: "upstream-token",
        token_type: "Bearer",
        scope: options.scope,
        id_token: options.missingId ? undefined : idToken,
      });
    }

    throw new Error(`Unexpected auth request: ${url}`);
  });

  return {
    upstream,
    options,
    authorize(url: URL) {
      nonce = url.searchParams.get("nonce") ?? "";
    },
    overrideClaims(value: JWTPayload) {
      claims = value;
    },
    subject(value: string) {
      subject = value;
    },
    corruptSignature() {
      invalidSignature = true;
    },
  };
}
