import { expect } from "e2e";
import { Scene } from "../src/shared/scene.ts";
import { test } from "./fixtures.ts";
import { live } from "./web-engine.ts";

test("moving every element of a large board saves it without dropping the connection", async ({
  app,
  workspace,
}) => {
  const scene = new Scene([]);
  const drawn = scene.addNode({ op: "add_node", label: "Service" }, "human");
  const count = 4000; // about 2 MB of elements
  workspace.remoteElements = Array.from({ length: count }, (_, i) => ({
    ...drawn,
    id: `service-${i}`,
    boundElements: null,
    x: (i % 50) * 200,
    y: Math.floor(i / 50) * 100,
    index: null,
  }));
  await app.open("/d/practice");
  await expect.poll(() => workspace.connections).toBe(1);
  await expect
    .poll(() => live.page().evaluate(() => window.excalidrawAPI?.getSceneElements().length))
    .toBe(count);

  await live.page().evaluate(() => {
    const api = window.excalidrawAPI;
    api?.updateScene({
      elements: api.getSceneElements().map((element) => ({
        ...element,
        x: element.x + 10_000,
        version: element.version + 10,
      })),
    });
  });

  await expect
    .poll(
      () =>
        new Set(
          workspace.elements
            .flatMap((update) => update.elements)
            .filter((element) => element.x >= 10_000)
            .map((element) => element.id),
        ).size,
    )
    .toBe(count);
  expect(workspace.connections).toBe(1);
});

test("an embedded canvas asks its host for the library instead of opening the home page", async ({
  app,
  browser,
  screen,
  workspace,
}) => {
  // Unframed, the page is its own parent, so it receives the messages meant for the host.
  const host = encodeURIComponent(new URL(app.baseUrl ?? "").origin);
  await app.open(`/d/practice?host_origin=${host}`);
  await expect.poll(() => workspace.connections).toBe(1);
  await live.page().evaluate(() => {
    window.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
      document.documentElement.dataset.hostMessage = JSON.stringify(data);
    });
  });

  await browser.keyboard.press("ControlOrMeta+/");
  await live.page().locator(".command-palette-dialog input").fill("All diagrams");
  await live.page().locator(".command-item", { hasText: "All diagrams" }).click();

  await expect
    .poll(() => live.page().evaluate(() => document.documentElement.dataset.hostMessage))
    .toBe(JSON.stringify({ type: "system-design.library" }));
  expect(new URL(live.page().url()).pathname).toBe("/d/practice");

  await live
    .page()
    .evaluate(() => window.excalidrawAPI?.toggleSidebar({ name: "default", tab: "share" }));
  await expect(screen.getByRole("heading", "Connect", { exact: true })).toBeVisible();
  await expect(screen.getByRole("link", "All diagrams →", { exact: true })).toHaveCount(0);
});

test("the chat preview draws a sticky note behind its text", async ({ app }) => {
  const scene = new Scene([]);
  const note = scene.addNote({ op: "add_note", text: "Cache misses?" }, "agent");
  await app.open("/");

  await live.page().addScriptTag({
    type: "module",
    content: `
      import { renderScene } from "/src/view/render.ts";
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      document.body.replaceChildren(svg);
      renderScene(svg, ${JSON.stringify(scene.live())});
    `,
  });
  await expect.poll(() => live.page().locator("svg text").count()).toBe(1);

  const box = await live.page().evaluate(() => {
    const paper = document.querySelector<SVGPathElement>('path[fill="#ffdf6b"]')?.getBBox();

    return paper && { width: Math.round(paper.width), height: Math.round(paper.height) };
  });

  await app.screenshot("chat-preview-note");
  expect(box).toEqual({ width: note.width, height: note.height });
});
