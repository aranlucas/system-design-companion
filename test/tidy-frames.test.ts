import { describe, expect, it } from "vitest";
import { tidyFrames } from "../src/app/tidy-frames.ts";

const drawing = [
  { id: "services", type: "frame", frameId: null },
  { id: "api", type: "rectangle", frameId: "services" },
  { id: "db", type: "ellipse", frameId: "services" },
  { id: "note", type: "text", frameId: null },
  { id: "constructor", type: "rectangle", frameId: "other" },
];

describe("canvas tidy scope", () => {
  it("reserves whole-diagram tidy for an empty selection", () => {
    expect(tidyFrames(drawing, {})).toEqual([]);
    expect(tidyFrames(drawing, { api: false })).toEqual([]);
  });

  it("stops when all selected elements have disappeared", () => {
    expect(tidyFrames(drawing, { removed: true })).toBeNull();
    expect(tidyFrames([], { api: true })).toBeNull();
  });

  it("keeps surviving selections scoped and deduplicates frames and their children", () => {
    expect(tidyFrames(drawing, { removed: true, api: true })).toEqual(["services"]);
    expect(tidyFrames(drawing, { services: true, api: true, db: true, note: true })).toEqual([
      "services",
      null,
    ]);
  });

  it("keeps top-level selections separate from unrelated frames", () => {
    expect(tidyFrames(drawing, { note: true })).toEqual([null]);
  });
});
