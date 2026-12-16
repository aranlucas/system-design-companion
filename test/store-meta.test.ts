// Capability link parsing and component catalog.
import { describe, expect, it } from "vitest";
import { parseLink } from "@/worker/store.ts";
import { COMPONENTS } from "@/shared/components.ts";

describe("parseLink", () => {
  it("parses full share links", () => {
    expect(parseLink("https://foo.workers.dev/d/abcDEFGH?k=key-123_456")).toEqual({
      id: "abcDEFGH",
    });
  });

  it("parses paths, bare pairs and links with extra params", () => {
    expect(parseLink("/d/abcDEFGH?k=secret1")).toEqual({ id: "abcDEFGH" });
    expect(parseLink("abcDEFGH?k=secret1")).toEqual({ id: "abcDEFGH" });
    expect(parseLink("/d/abcDEFGH?foo=1&k=secret1")).toEqual({ id: "abcDEFGH" });
  });

  it("rejects garbage, short ids and ignores keys", () => {
    expect(parseLink("hello")).toBeNull();
    expect(parseLink("abc?k=secret1")).toBeNull();
    expect(parseLink("/d/abcDEFGH")).toEqual({ id: "abcDEFGH" });
    expect(parseLink("/d/abcDEFGH?k=")).toEqual({ id: "abcDEFGH" });
  });
});

describe("component catalog", () => {
  it("has unique kinds", () => {
    const kinds = COMPONENTS.map((c) => c.kind);
    expect(new Set(kinds).size).toBe(kinds.length);
  });
});
