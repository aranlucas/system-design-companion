import { describe, expect, it } from "vitest";
import { Scene, type Op } from "@/shared/scene.ts";

const apply = (s: Scene, ops: Op[]) => {
  expect(s.apply(ops, "agent").filter((r) => !r.ok)).toEqual([]);
};

const labels = (s: Scene) => s.graph().nodes.map((n) => n.label);

const withCache = () => {
  const s = new Scene([]);
  apply(s, [{ op: "add_node", label: "Sessions", kind: "cache" }]);
  expect(labels(s)).toEqual(["Sessions"]);

  return s;
};

// Reading the graph builds the scene's lookups; each edit after that must be visible through them.
describe("scene lookups after an edit", () => {
  it("finds the caption and artwork of an icon added after the first read", () => {
    const s = withCache();
    apply(s, [{ op: "add_node", label: "Orders", kind: "database" }]);
    expect(labels(s)).toEqual(["Sessions", "Orders"]);
    const parts = s.live().length;
    apply(s, [{ op: "remove", target: "Orders" }]);
    expect(labels(s)).toEqual(["Sessions"]);
    expect(s.live().length).toBeLessThan(parts - 2); // node, caption and artwork all go
  });

  it("keeps the label when an icon becomes a plain shape", () => {
    const s = withCache();
    // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- Public patch wire key.
    apply(s, [{ op: "update", target: "Sessions", shape: "rectangle" }]);
    expect(labels(s)).toEqual(["Sessions"]);
    expect(s.live()).toHaveLength(2); // the shape and its label; the artwork is gone
  });

  it("drops elements that a restore removes", () => {
    const s = withCache();
    const before = structuredClone(s.live());
    apply(s, [{ op: "add_node", label: "Orders", kind: "database" }]);
    expect(labels(s)).toHaveLength(2);
    s.restoreTo(before);
    expect(labels(s)).toEqual(["Sessions"]);
  });
});
