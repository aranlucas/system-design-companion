import { afterEach, describe, expect, it, vi } from "vitest";
import { browserEnv, sessionCookie } from "@test/helpers/browser-principal.ts";
import { testCtx } from "@test/helpers/fakes.ts";
import worker from "@/worker/index.ts";
import { createDiagram } from "@/worker/store.ts";

const ORIGIN = "https://design.example";

async function fixture() {
  const { env } = browserEnv();
  env.ZEROROUTER_API_KEY = "test-gateway-key";
  const board = await createDiagram(env, "Disposable interview", undefined, "auth%3A1");

  const upstream = vi.fn<typeof fetch>(() =>
    Promise.resolve(Response.json({ type: "answer", sdp: "v=0\r\n" })),
  );

  vi.stubGlobal("fetch", upstream);

  return {
    env,
    upstream,
    call: (cookie = sessionCookie(), origin = ORIGIN, body = '{"sdp":"v=0"}') =>
      worker.fetch(
        new Request(`${ORIGIN}/api/d/${board.id}/interview`, {
          method: "POST",
          headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" },
          body,
        }),
        env,
        testCtx(),
      ),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("GPT-Live signaling", () => {
  it("uses the app key and pins the ZeroRouter request to GPT-Live", async () => {
    const { call, upstream } = await fixture();
    const response = await call(sessionCookie(), ORIGIN, '{"sdp":"v=0","model":"auto"}');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ type: "answer", sdp: "v=0\r\n" });
    expect(upstream).toHaveBeenCalledTimes(1);
    const [url, init] = upstream.mock.calls[0];
    expect(url).toBe("https://router.lucasarango.space/v1/live/sessions");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer test-gateway-key");
    expect(init?.body).toContain('"model":"gpt-live-latest"');
    expect(init?.body).not.toContain('"auto"');
  });

  it("rejects signed-out, cross-origin and non-owner signaling before contacting the gateway", async () => {
    const { call, upstream } = await fixture();
    expect((await call("")).status).toBe(401);
    expect((await call(sessionCookie("2"))).status).toBe(403);
    expect((await call(sessionCookie(), "https://other.example")).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("preserves shared Auth while the old ChatGPT endpoints are gone", async () => {
    const { env } = await fixture();
    const headers = { Cookie: sessionCookie() };

    const session = await worker.fetch(
      new Request(`${ORIGIN}/api/auth/session`, { headers }),
      env,
      testCtx(),
    );

    expect(await session.json()).toEqual({ signedIn: true, authEnabled: true });

    const legacy = await worker.fetch(
      new Request(`${ORIGIN}/api/chatgpt/session`, { headers }),
      env,
      testCtx(),
    );

    expect(legacy.status).toBe(404);
  });
});
