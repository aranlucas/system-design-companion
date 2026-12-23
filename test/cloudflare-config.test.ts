import { describe, expect, it } from "vitest";

import config from "../cloudflare.config.ts";

function bindingsFor(isPreview: boolean) {
  const resolved = config({ isPreview, mode: "production" });

  return resolved.worker?.env;
}

describe("cloudflare.config.ts", () => {
  it("keeps preview D1, R2 and OAuth KV separate from production", () => {
    const prod = bindingsFor(false);
    const preview = bindingsFor(true);

    for (const name of ["DB", "BUCKET", "OAUTH_KV"] as const) {
      expect(preview?.[name]).not.toEqual(prod?.[name]);
    }
  });

  it("keeps the production D1 and OAuth KV ids stable", () => {
    const prod = bindingsFor(false);

    expect(JSON.stringify(prod?.DB)).toContain("821bb52f-1ad9-4534-9db0-09232af6e753");
    expect(JSON.stringify(prod?.OAUTH_KV)).toContain("41212830bf3f4cf983bfe78f6e86a55d");
  });
});
