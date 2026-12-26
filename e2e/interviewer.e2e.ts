import { readFile } from "node:fs/promises";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { storedElementsSchema } from "../src/shared/schemas.ts";
import { expect } from "e2e";
import { z } from "zod";

import { test, type MockWorkspace } from "./fixtures.ts";
import { live } from "./web-engine.ts";

declare global {
  interface Window {
    interviewEvents: string[];
    excalidrawAPI: ExcalidrawImperativeAPI | null;
  }
}

test("Auth sign-in opens the private workspace and creates a board", async ({
  app,
  screen,
  workspace,
}) => {
  workspace.signedIn = false;
  await app.open();
  await expect(screen.getByRole("link", "Sign in", { exact: true })).toBeVisible();
  await expect(screen.getByRole("button", "Continue with ChatGPT")).toHaveCount(0);
  await app.screenshot("auth-home-sign-in");
  await screen.getByRole("link", "Sign in", { exact: true }).tap();
  await expect(screen.getByRole("heading", "New diagram")).toBeVisible();
  await screen.getByLabel("Diagram name").fill("Practice board");
  await screen.getByRole("button", "Create diagram").tap();
  await expect(screen.getByRole("button", "Open interviewer")).toBeVisible();
  await app.screenshot("auth-board-created");
});

async function mockVoice() {
  await live.context().addInitScript(() => {
    const sent: string[] = [];
    window.interviewEvents = sent;

    const createChannel = () => {
      const channel = Object.assign(new EventTarget(), {
        readyState: "open",
        send(raw: string) {
          sent.push(raw);

          if (raw.includes('"session.close"')) {
            channel.dispatchEvent(
              new MessageEvent("message", {
                data: JSON.stringify({ type: "session.closed" }),
              }),
            );
          }
        },
        close() {},
      });

      return channel;
    };

    class Peer extends EventTarget {
      iceGatheringState = "complete";
      localDescription = { sdp: "v=0" };
      channel = createChannel();

      addTrack() {}
      createDataChannel() {
        return this.channel;
      }
      createOffer() {
        return this.localDescription;
      }
      setLocalDescription() {}
      setRemoteDescription() {
        this.channel.dispatchEvent(new Event("open"));
        this.channel.dispatchEvent(
          new MessageEvent("message", {
            data: JSON.stringify({
              type: "session.output_transcript.delta",
              delta: "How does this design handle failure?",
            }),
          }),
        );
      }

      close() {}
    }

    Object.defineProperty(window, "RTCPeerConnection", { value: Peer });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: () => ({ getAudioTracks: () => [{ enabled: true, stop() {} }] }),
    });
  });
}

const voiceEvents = () => live.page().evaluate(() => window.interviewEvents);

test("GPT-Live receives canvas edits and typed answers but ignores view changes", async ({
  app,
  screen,
  browser,
  workspace,
}) => {
  await mockVoice();
  await app.open("/d/practice");
  await screen.getByRole("button", "Open interviewer").tap();
  await expect(screen.getByRole("button", "Continue with ChatGPT")).toHaveCount(0);
  await expect(screen.getByRole("link", "ZeroRouter request activity")).toBeVisible();
  await screen.getByRole("button", "Start interview").tap();
  await expect(screen.getByText("How does this design handle failure?")).toBeVisible();
  expect(workspace.requests).toEqual(['{"sdp":"v=0"}']);
  await live.page().clock.install();
  await browser.keyboard.press("r");
  await browser.mouse.move(350, 250);
  await browser.mouse.down();
  await browser.mouse.move(550, 400);
  await browser.mouse.up();
  await expect.poll(() => workspace.elements.length).toBeGreaterThan(0);
  await live.page().clock.runFor(16_000);
  expect((await voiceEvents())[1]).toContain("Added rectangle");
  await screen.getByRole("button", "Zoom in").tap();
  await live.page().clock.runFor(16_000);
  expect(await voiceEvents()).toHaveLength(2);
  await screen.getByLabel("Your answer").fill("I would replicate the database.");
  await screen.getByRole("button", "Send answer").tap();
  expect((await voiceEvents())[2]).toContain("replicate the database");
  await screen.getByRole("button", "End interview").tap();
  await expect(screen.getByRole("button", "Start interview")).toBeVisible();
  expect((await voiceEvents())[3]).toContain("session.close");
});

test("a failed voice setup can be retried", async ({ app, screen, workspace }) => {
  await mockVoice();
  workspace.failResponse = true;
  await app.open("/d/practice");
  await screen.getByRole("button", "Open interviewer").tap();
  await screen.getByRole("button", "Start interview").tap();
  await expect(screen.getByText("Voice setup unavailable")).toBeVisible();
  workspace.failResponse = false;
  await screen.getByRole("button", "Start interview").tap();
  await expect(screen.getByText("How does this design handle failure?")).toBeVisible();
});

/** Edges of an element's contents: text can be wider than the element that holds it. */
function contentEdges(node: Element) {
  const contents = document.createRange();
  contents.selectNodeContents(node);
  const { left, right } = contents.getBoundingClientRect();

  return { left, right };
}

function edges(node: Element) {
  const { left, right, top, bottom } = node.getBoundingClientRect();

  return { left, right, top, bottom };
}

async function expectTopRightButtonsToFit(width: number) {
  const page = live.page();
  await page.setViewportSize({ width, height: 844 });
  const interviewer = page.getByRole("button", { name: "Open interviewer" });
  const shareButton = page.getByRole("button", { name: "Live collaboration..." });
  // A trial click fails when another element would receive it.
  await interviewer.click({ trial: true });
  await shareButton.click({ trial: true });

  const button = await interviewer.locator(".sidebar-trigger").evaluate(edges);
  const label = await interviewer.getByText("Interviewer").evaluate(contentEdges);
  const share = await shareButton.evaluate(edges);
  expect(label.left).toBeGreaterThanOrEqual(button.left);
  expect(label.right).toBeLessThanOrEqual(button.right);
  // Beside each other on a phone; on a tablet the share button wraps below.
  expect(button.right <= share.left || button.bottom <= share.top).toBe(true);
  expect(share.right).toBeLessThanOrEqual(width);
}

test("the interviewer is usable from the mobile canvas menu", async ({ app, screen, browser }) => {
  await mockVoice();
  await browser.setViewport({ width: 390, height: 844 });
  await app.open("/d/practice");
  await expectTopRightButtonsToFit(768);
  await expectTopRightButtonsToFit(320);
  await expectTopRightButtonsToFit(390);
  await screen.getByRole("button", "Canvas menu").tap();
  await screen.getByRole("menuitem", "Interviewer").tap();
  await screen.getByRole("button", "Start interview").tap();
  await expect(screen.getByText("How does this design handle failure?")).toBeVisible();
  await screen.getByLabel("Your answer").fill("The target is one million requests per day.");
  await screen.getByRole("button", "Send answer").tap();
  await expect(screen.getByText("The target is one million requests per day.")).toBeVisible();
  await app.screenshot("mobile-interviewer");
});

// PartySocket waits 3 s before the first retry and 3.9 s before the second.
// Advance the page timers, then observe the actual socket and canvas updates.
const FIRST_RETRY_MS = 3_000;

// Real canvas reconciliation and socket reconnect; the server snapshot is controlled.
test("reliability regression: reconnect resends the equal-version local winner", async ({
  app,
  browser,
  screen,
  workspace,
}) => {
  await app.open("/d/practice");
  await expect.poll(() => workspace.connections).toBe(1);
  await screen.getByRole("button", "Rectangle", { exact: true }).tap();
  await browser.mouse.move(350, 250);
  await browser.mouse.down();
  await browser.mouse.move(550, 400);
  await browser.mouse.up();
  await expect.poll(() => workspace.elements.length).toBeGreaterThan(0);

  await browser.keyboard.press("Escape");

  const scene = storedElementsSchema.parse(
    await live.page().evaluate(() => {
      return window.excalidrawAPI?.getSceneElements();
    }),
  );

  const local = scene.find((el) => el.type === "rectangle");

  expect(local).toBeDefined();

  if (!local) {
    throw new Error("Drawing did not produce a rectangle");
  }

  await expect
    .poll(() =>
      workspace.elements
        .flatMap((update) => update.elements)
        .some(
          (el) =>
            el.id === local.id &&
            el.version === local.version &&
            el.versionNonce === local.versionNonce,
        ),
    )
    .toBe(true);
  workspace.remoteElements = [{ ...local, x: local.x + 200, versionNonce: local.versionNonce + 1 }];
  const before = workspace.elements.length;
  await live.page().clock.install();
  await workspace.disconnect();
  await expect(screen.getByText("Offline, reconnecting…", { exact: false })).toBeVisible();
  await live.page().clock.runFor(FIRST_RETRY_MS);
  await expect.poll(() => workspace.connections).toBe(2);
  await expect
    .poll(
      () =>
        workspace.elements
          .slice(before)
          .flatMap((update) => update.elements)
          .some(
            (el) =>
              el.id === local.id &&
              el.x === local.x &&
              el.version === local.version &&
              el.versionNonce === local.versionNonce,
          ),
      { message: "Local conflict winner was not resent after reconnect" },
    )
    .toBe(true);
});

test("a failed interview setup preserves the saved scene and reload warns about offline edits", async ({
  app,
  screen,
  browser,
  workspace,
}) => {
  await mockVoice();
  await app.open("/d/practice");
  await expect.poll(() => workspace.connections).toBe(1);
  await screen.getByRole("button", "Rectangle", { exact: true }).tap();
  await browser.mouse.move(350, 250);
  await browser.mouse.down();
  await browser.mouse.move(550, 400);
  await browser.mouse.up();
  await browser.keyboard.press("Escape");
  await expect.poll(() => workspace.elements.length).toBeGreaterThan(0);
  const page = live.page();

  const scene = () =>
    page.evaluate(() =>
      window.excalidrawAPI
        ?.getSceneElements()
        .map(({ id, x, y, width, height }) => ({ id, x, y, width, height })),
    );

  const saved = await scene();
  workspace.remoteElements = storedElementsSchema.parse(workspace.elements.at(-1)?.elements);

  workspace.failResponse = true;
  await screen.getByRole("button", "Open interviewer").tap();
  await screen.getByRole("button", "Start interview").tap();
  await expect(screen.getByText("Voice setup unavailable")).toBeVisible();
  expect(await scene()).toEqual(saved);

  const dialogs: string[] = [];
  await browser.onDialog("dismiss");
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.type());
  });
  await page.reload();
  await expect.poll(scene).toEqual(saved);
  expect(dialogs).toEqual([]);

  // Hold the reconnect timer until the user has canceled navigation.
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 1000);
  await workspace.disconnect();
  await screen.getByRole("button", "Ellipse", { exact: true }).tap();
  await browser.mouse.move(250, 350);
  await browser.mouse.down();
  await browser.mouse.move(450, 500);
  await browser.mouse.up();
  await page.clock.runFor(100);
  expect(workspace.connections).toBe(2);
  const edited = await scene();
  expect(edited).toHaveLength(2);
  await page.evaluate(() => location.reload());
  await expect.poll(() => dialogs).toEqual(["beforeunload"]);
  expect(await scene()).toEqual(edited);

  await page.clock.resume();
  await page.clock.runFor(6000);
  await expect.poll(() => workspace.connections).toBe(3);
  await expect
    .poll(() => workspace.elements.at(-1)?.elements.some((element) => element.type === "ellipse"))
    .toBe(true);
  expect(await scene()).toEqual(edited);

  workspace.remoteElements.push(...storedElementsSchema.parse(workspace.elements.at(-1)?.elements));
  await page.reload();
  await expect.poll(scene).toEqual(edited);
  expect(dialogs).toEqual(["beforeunload"]);
});

/** Dismisses the closed dialog and tries to draw; returns how many elements the canvas gained. */
async function drawAfterDismissing() {
  const page = live.page();
  const count = () => page.evaluate(() => window.excalidrawAPI?.getSceneElements().length ?? 0);
  const before = await count();
  await page.keyboard.press("Escape");
  await expect.poll(() => page.getByRole("dialog").count()).toBe(0);
  await page.keyboard.press("r");
  await page.mouse.move(600, 450);
  await page.mouse.down();
  await page.mouse.move(750, 550);
  await page.mouse.up();

  return (await count()) - before;
}

const finalCloses = [
  { reason: "Diagram deleted", message: "This diagram is no longer available." },
  { reason: "Sign in again", message: "Your access to this diagram needs a new sign-in." },
];

for (const { reason, message } of finalCloses) {
  test(`a "${reason}" close explains itself and stops reconnecting`, async ({
    app,
    screen,
    workspace,
  }) => {
    await live.context().clock.install();
    await app.open("/d/practice");
    await expect.poll(() => workspace.connections).toBe(1);
    // Closing right after the first sync must not lose the message to the loaded state.
    await workspace.disconnect(1008, reason);
    await expect(screen.getByText(message, { exact: false })).toBeVisible();
    // Longer than partysocket's maximum backoff.
    await live.page().clock.runFor(15_000);
    expect(workspace.connections).toBe(1);
    // Nothing is unsaved, so there is nothing to offer.
    await expect(screen.getByRole("button", "Download local copy")).toHaveCount(0);
    // Nothing drawn now could be saved, so the canvas takes no more edits.
    expect(await drawAfterDismissing()).toBe(0);
  });
}

test("an open board keeps Excalidraw's own view mode", async ({ app, screen }) => {
  await app.open("/d/practice");
  // Shown once the board has loaded; the first sync closes an open menu.
  await expect(screen.getByText("Sketch your system", { exact: false })).toBeVisible();
  const page = live.page();
  await page.mouse.click(1000, 600, { button: "right" });
  await page.getByRole("button", { name: "View mode" }).click();
  await expect
    .poll(() => page.evaluate(() => window.excalidrawAPI?.getAppState().viewModeEnabled))
    .toBe(true);
});

const recoverableCloses = [
  {
    code: 4413,
    reason: "Diagram element limit reached",
    status: "Diagram is full. Your latest changes are not saved.",
  },
  { code: 4400, reason: "Invalid canvas message", status: "Offline, reconnecting…" },
];

for (const { code, reason, status } of recoverableCloses) {
  test(`a "${reason}" close keeps the canvas and reconnects`, async ({
    app,
    screen,
    workspace,
  }) => {
    await app.open("/d/practice");
    await expect.poll(() => workspace.connections).toBe(1);
    await live.page().clock.install();
    await workspace.disconnect(code, reason);
    await expect(screen.getByText(status, { exact: false })).toBeVisible();
    await app.screenshot(`close-${code}`);
    await expect(screen.getByText("no longer available", { exact: false })).toHaveCount(0);
    await live.page().clock.runFor(FIRST_RETRY_MS);
    await expect.poll(() => workspace.connections, { timeout: 10_000 }).toBe(2);
  });
}

const savedFileSchema = z.object({
  type: z.literal("excalidraw"),
  elements: z.array(z.looseObject({ id: z.string() })),
  files: z.record(z.string(), z.looseObject({ dataURL: z.string() })),
});

test("a full board offers a local copy until the room saves the changes", async ({
  app,
  browser,
  screen,
  workspace,
}) => {
  const page = live.page;
  const pixel = "data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=";

  const draw = async (tool: string, x: number) => {
    await screen.getByRole("button", tool, { exact: true }).tap();
    await browser.mouse.move(x, 300);
    await browser.mouse.down();
    await browser.mouse.move(x + 150, 400);
    await browser.mouse.up();
    await browser.keyboard.press("Escape");
  };

  const idOf = async (type: string) => {
    const scene = storedElementsSchema.parse(
      await page().evaluate(() => window.excalidrawAPI?.getSceneElements()),
    );

    return scene.find((element) => element.type === type)?.id;
  };

  const savedIds = () =>
    workspace.elements.flatMap((update) => update.elements).map((element) => element.id);

  const message = screen.getByText("Diagram is full. Your latest changes are not saved.");
  const download = screen.getByRole("button", "Download local copy");

  await app.open("/d/practice");
  await expect.poll(() => workspace.connections).toBe(1);
  await expect(download).toHaveCount(0);

  // Installed before the refusal, so the reconnect timer is held too.
  const now = Date.now();
  await page().clock.install({ time: now });
  await page().clock.pauseAt(now + 1000);
  workspace.full = true;
  await draw("Rectangle", 350);
  await page().clock.runFor(100);
  await expect(download).toBeVisible();
  await expect(message).toBeVisible();
  await app.screenshot("full-board");

  // The canvas must still accept edits.
  await draw("Ellipse", 600);
  const rectangle = await idOf("rectangle");
  const ellipse = await idOf("ellipse");
  expect(rectangle).toBeDefined();
  expect(ellipse).toBeDefined();
  await page().evaluate((dataURL) => {
    const api = window.excalidrawAPI;
    const [drawn] = api?.getSceneElements() ?? [];

    if (!api || !drawn) {
      throw new Error("Drawing did not reach the canvas");
    }

    const image = {
      ...drawn,
      id: "local-image",
      type: "image",
      fileId: "local-file",
      status: "pending",
      scale: [1, 1],
      crop: null,
    };

    const file = { id: "local-file", dataURL, mimeType: "image/gif", created: 1 };
    // SAFETY: Every BinaryFileData field is set above; only its nominal id and dataURL brands are missing.
    api.addFiles([file as never]);
    // SAFETY: A complete drawn element plus every image-only field; only the fileId brand is missing.
    api.updateScene({ elements: [...api.getSceneElements(), image as never] });
  }, pixel);

  expect(workspace.connections).toBe(1);

  const pending = page().waitForEvent("download");
  await download.tap();
  const file = await pending;
  expect(file.suggestedFilename()).toBe("practice.excalidraw");
  const copy = savedFileSchema.parse(JSON.parse(await readFile(await file.path(), "utf8")));
  expect(copy.elements.map((element) => element.id)).toEqual(
    expect.arrayContaining([rectangle, ellipse, "local-image"]),
  );
  expect(copy.files["local-file"]?.dataURL).toBe(pixel);
  expect(savedIds()).toEqual([]);

  // Reconnecting is not saving: the first sync arrives, but the resend is still held.
  const [drawn] = storedElementsSchema.parse(
    await page().evaluate(() => window.excalidrawAPI?.getSceneElements()),
  );

  workspace.remoteElements = [{ ...drawn, id: "from-room", index: "a9" }].flatMap((element) =>
    storedElementsSchema.parse([element]),
  );

  const before = workspace.connections;

  // Keep the final 500 ms step so the test can stop after sync and before the 60 ms send timer.
  await page().clock.runFor(FIRST_RETRY_MS - 500);
  await expect
    .poll(async () => {
      if (workspace.connections === before) {
        await page().clock.runFor(500);
      }

      return page().evaluate(() =>
        window.excalidrawAPI?.getSceneElements().some((element) => element.id === "from-room"),
      );
    })
    .toBe(true);
  await expect(download).toBeVisible();

  // The room refuses the resend too.
  await page().clock.runFor(100);
  await expect(download).toBeVisible();
  expect(savedIds()).toEqual([]);

  workspace.full = false;
  await page().clock.resume();
  await page().clock.runFor(4_000);
  await expect
    .poll(savedIds, { timeout: 15_000 })
    .toEqual(expect.arrayContaining([rectangle, ellipse, "local-image"]));
  await expect(download).toHaveCount(0);
  await expect(message).toHaveCount(0);
});

/** Draws with the page clock held, then lets the tab send what was drawn. */
async function drawHeld(tool: "Rectangle" | "Ellipse", x: number) {
  const page = live.page();
  await page.getByRole("button", { name: tool, exact: true }).click();
  await page.mouse.move(x, 300);
  await page.mouse.down();
  await page.mouse.move(x + 150, 400);
  await page.mouse.up();
  await page.keyboard.press("Escape");
  await page.clock.runFor(100);
}

async function deleteAll() {
  const page = live.page();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Delete");
  await expect
    .poll(() => live.page().evaluate(() => window.excalidrawAPI?.getSceneElements().length))
    .toBe(0);
}

/** Holds reconnects, so a test decides when the tab comes back. */
async function holdClock() {
  const now = Date.now();
  await live.page().clock.install({ time: now });
  await live.page().clock.pauseAt(now + 1000);
}

/** Runs the held clock until the tab has reconnected and resent its edits. */
async function reconnect(connections: () => number) {
  const before = connections();
  await live.page().clock.runFor(FIRST_RETRY_MS - 500);
  await expect
    .poll(async () => {
      await live.page().clock.runFor(500);

      return connections();
    })
    .toBeGreaterThan(before);
  await live.page().clock.runFor(100);
}

test("reloading a full board warns about the refused edits", async ({
  app,
  browser,
  screen,
  workspace,
}) => {
  await app.open("/d/practice");
  await expect.poll(() => workspace.connections).toBe(1);
  await holdClock();
  const dialogs: string[] = [];
  await browser.onDialog("dismiss");
  live.page().on("dialog", (dialog) => {
    dialogs.push(dialog.type());
  });

  workspace.full = true;
  await drawHeld("Rectangle", 350);
  await expect(screen.getByRole("button", "Download local copy")).toBeVisible();
  await live.page().evaluate(() => location.reload());
  await expect.poll(() => dialogs).toEqual(["beforeunload"]);
});

test("undoing the refused element frees a full board without losing a stored deletion", async ({
  app,
  screen,
  workspace,
}) => {
  const updates = (type: string) =>
    workspace.elements
      .flatMap((update) => update.elements)
      .filter((element) => element.type === type);

  const download = screen.getByRole("button", "Download local copy");

  await app.open("/d/practice");
  await expect.poll(() => workspace.connections).toBe(1);
  await holdClock();
  await drawHeld("Rectangle", 350);
  await expect.poll(() => updates("rectangle").length).toBeGreaterThan(0);
  workspace.remoteElements = updates("rectangle").slice(-1);

  workspace.full = true;
  await drawHeld("Ellipse", 600);
  await expect(download).toBeVisible();

  await screen.getByRole("button", "Undo").tap();
  await deleteAll();
  await reconnect(() => workspace.connections);

  await expect.poll(() => updates("rectangle").at(-1)?.isDeleted).toBe(true);
  expect(updates("ellipse")).toEqual([]);
  await expect(download).toHaveCount(0);
  // Longer than the maximum backoff: the room had no reason to close the tab again.
  const { connections } = workspace;
  await live.page().clock.runFor(15_000);
  expect(workspace.connections).toBe(connections);
});

test("a deletion is sent when the room may have stored the element", async ({ app, workspace }) => {
  await app.open("/d/practice");
  await expect.poll(() => workspace.connections).toBe(1);
  await holdClock();
  workspace.loseUpdates = true;
  await drawHeld("Rectangle", 350);
  await workspace.disconnect();
  await deleteAll();
  workspace.loseUpdates = false;
  await reconnect(() => workspace.connections);
  await expect
    .poll(() => workspace.elements.flatMap((update) => update.elements))
    .toEqual([expect.objectContaining({ type: "rectangle", isDeleted: true })]);
});

const closedWithUnsavedWork = [
  {
    reason: "Sign in again",
    message: "Your access to this diagram needs a new sign-in.",
    close: async (workspace: MockWorkspace) => {
      workspace.signInExpired = true;
      await drawHeld("Rectangle", 350);
    },
  },
  {
    reason: "Diagram deleted",
    message: "This diagram is no longer available.",
    close: async (workspace: MockWorkspace) => {
      workspace.full = true;
      await drawHeld("Rectangle", 350);
      // The board goes away after the tab reconnects, before the resend is answered.
      workspace.loseUpdates = true;
      await reconnect(() => workspace.connections);
      await workspace.disconnect(1008, "Diagram deleted");
    },
  },
];

for (const { reason, message, close } of closedWithUnsavedWork) {
  test(`a "${reason}" close keeps unsaved work downloadable`, async ({
    app,
    browser,
    screen,
    workspace,
  }) => {
    const page = live.page;
    await app.open("/d/practice");
    await expect.poll(() => workspace.connections).toBe(1);
    await holdClock();
    await close(workspace);

    const dialog = page().getByRole("dialog");
    await expect.poll(() => dialog.innerText()).toContain(message);
    await app.screenshot("closed-dialog");

    const downloaded = async (button: ReturnType<typeof dialog.getByRole>) => {
      const pending = page().waitForEvent("download");
      await button.click();
      const path = await (await pending).path();

      return savedFileSchema.parse(JSON.parse(await readFile(path, "utf8"))).elements;
    };

    const rectangle = [expect.objectContaining({ type: "rectangle" })];
    const name = "Download local copy";
    expect(await downloaded(dialog.getByRole("button", { name }))).toEqual(rectangle);

    // Dismissing the dialog must not take the only copy of the work with it.
    expect(await drawAfterDismissing()).toBe(0);
    await expect(screen.getByText(message, { exact: false })).toBeVisible();
    await expect(screen.getByRole("button", name)).toBeVisible();
    await app.screenshot("closed-badge");

    // On a phone the reason wraps: it stays on screen and clear of the button, which still works.
    await browser.setViewport({ width: 390, height: 844 });
    await page().clock.runFor(500);
    await app.screenshot("closed-badge-phone");
    // Excalidraw's phone button for leaving view mode would do nothing here.
    expect(await page().locator(".disable-view-mode").isVisible()).toBe(false);
    const badgeButton = page().getByRole("button", { name });
    const reasonBox = await page().getByText(message).boundingBox();
    const buttonBox = await badgeButton.boundingBox();

    if (!reasonBox || !buttonBox) {
      throw new Error("The closed badge is not on screen");
    }

    for (const box of [reasonBox, buttonBox]) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
      expect(box.y + box.height).toBeLessThanOrEqual(844);
    }

    expect(reasonBox.y + reasonBox.height).toBeLessThanOrEqual(buttonBox.y);
    expect(await downloaded(badgeButton)).toEqual(rectangle);
  });
}
