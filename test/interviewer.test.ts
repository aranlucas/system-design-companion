import { describe, expect, it } from "vitest";
import { canvasChanges, hasCanvasChanges, observeCanvas } from "@/app/interview-changes.ts";

describe("interviewer canvas context", () => {
  it("tracks additions, label edits and removals without treating view changes as edits", () => {
    const original = [
      {
        id: "label",
        type: "text" as const,
        isDeleted: false,
        text: "Database",
        x: 20,
        y: 30,
        width: 100,
        height: 40,
        version: 1,
        versionNonce: 1,
      },
    ];

    const before = observeCanvas(original);
    expect(hasCanvasChanges(canvasChanges(before, observeCanvas(original)))).toBe(false);

    const edited = [
      {
        id: "label",
        type: "text" as const,
        isDeleted: false,
        text: "Cache",
        x: 20,
        y: 30,
        width: 100,
        height: 40,
        version: 2,
        versionNonce: 2,
      },
      {
        id: "node",
        type: "rectangle" as const,
        isDeleted: false,
        x: 20,
        y: 40,
        width: 120,
        height: 80,
        version: 1,
        versionNonce: 1,
      },
    ];

    const changes = canvasChanges(before, observeCanvas(edited));
    expect(changes.added.map((element) => element.id)).toEqual(["node"]);
    expect(changes.updated[0].before.text).toBe("Database");
    expect(changes.updated[0].after.text).toBe("Cache");
    expect(
      canvasChanges(
        observeCanvas(edited),
        observeCanvas(
          edited.map((element) => ({ ...element, versionNonce: element.versionNonce + 1 })),
        ),
      ).updated,
    ).toHaveLength(2);
    expect(canvasChanges(observeCanvas(edited), new Map()).removed).toHaveLength(2);
  });
});
