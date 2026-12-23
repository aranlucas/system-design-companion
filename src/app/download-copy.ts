import { serializeAsJSON } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

/** Saves the canvas as this tab holds it, with its images, in Excalidraw's own file format. */
export function downloadCopy(api: ExcalidrawImperativeAPI, id: string) {
  const scene = serializeAsJSON(api.getSceneElements(), api.getAppState(), api.getFiles(), "local");

  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([scene], { type: "application/json" }));
  link.download = `${id}.excalidraw`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
