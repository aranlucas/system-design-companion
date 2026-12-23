import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const packageSchema = z.object({ devDependencies: z.object({ cf: z.string() }) });

describe("preview-cleanup workflow", () => {
  it("runs the same cf release the project pins", () => {
    const workflow = readFileSync(".github/workflows/preview-cleanup.yml", "utf8");
    const pkg = packageSchema.parse(JSON.parse(readFileSync("package.json", "utf8")));

    expect(/^\s*CF_VERSION:\s*(\S+)\s*$/m.exec(workflow)?.[1]).toBe(pkg.devDependencies.cf);
  });
});
