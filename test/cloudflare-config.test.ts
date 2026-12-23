import { describe, expect, it } from "vitest";

import config from "../cloudflare.config.ts";

// The provisioned resources each context must reach. Production values are the
// live Worker's bindings; preview values are the dedicated preview resources.
const PRODUCTION = {
  DB: { type: "d1", name: "system-design-companion", id: "821bb52f-1ad9-4534-9db0-09232af6e753" },
  BUCKET: { type: "r2", name: "system-design-companion" },
  OAUTH_KV: { type: "kv", id: "41212830bf3f4cf983bfe78f6e86a55d" },
};

const PREVIEW = {
  DB: {
    type: "d1",
    name: "system-design-companion-preview",
    id: "511519d3-cbd6-44be-8f66-a67e835bc5eb",
  },
  BUCKET: { type: "r2", name: "system-design-companion-preview" },
  OAUTH_KV: { type: "kv", id: "274ca9d72ca54cb39cb05ca61d50b21b" },
};

function workerFor(isPreview: boolean) {
  return config({ isPreview, mode: "production" }).worker;
}

const STORAGE = ["DB", "BUCKET", "OAUTH_KV"] as const;

/** Every resource name and id, quoted so "x" never matches inside "x-preview". */
function quotedIdentifiers(bindings: typeof PRODUCTION | typeof PREVIEW) {
  return STORAGE.flatMap((name) =>
    Object.entries(bindings[name])
      .filter(([key]) => key !== "type")
      .map(([, value]) => JSON.stringify(value)),
  );
}

function storageJson(isPreview: boolean) {
  const env = workerFor(isPreview)?.env;

  return JSON.stringify(STORAGE.map((name) => env?.[name]));
}

describe("cloudflare.config.ts", () => {
  it("binds production D1, R2 and OAuth KV to the production resources", () => {
    expect(workerFor(false)?.env).toMatchObject(PRODUCTION);
  });

  it("binds preview D1, R2 and OAuth KV to the preview resources", () => {
    expect(workerFor(true)?.env).toMatchObject(PREVIEW);
  });

  it("never mixes a production identifier into a preview binding, or the reverse", () => {
    const preview = storageJson(true);
    const production = storageJson(false);

    for (const value of quotedIdentifiers(PRODUCTION)) {
      expect(preview).not.toContain(value);
    }

    for (const value of quotedIdentifiers(PREVIEW)) {
      expect(production).not.toContain(value);
    }
  });

  it("keeps DiagramRoom as this Worker's SQLite Durable Object in both contexts", () => {
    for (const isPreview of [false, true]) {
      const worker = workerFor(isPreview);

      expect(worker?.name).toBe("system-design-companion");
      expect(worker?.exports).toMatchObject({
        DiagramRoom: { type: "durable-object", storage: "sqlite" },
      });
      expect(worker?.env?.ROOM).toMatchObject({
        type: "durable-object",
        exportName: "DiagramRoom",
        worker: { name: "system-design-companion" },
      });
    }
  });
});
