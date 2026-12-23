import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { storedElementsSchema } from "../src/shared/schemas.ts";
import { expect } from "e2e";

import { test } from "./fixtures.ts";
import { live } from "./web-engine.ts";

declare global {
  interface Window {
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

test("drawing changes reach the interviewer, view changes do not, and answers stream", async ({
  app,
  screen,
  browser,
  workspace,
}) => {
  await app.open("/d/practice");
  await screen.getByRole("button", "Open interviewer").tap();
  await screen.getByRole("button", "Start interview").tap();
  await expect(screen.getByText("Question 1:", { exact: false })).toBeVisible();
  await live.page().clock.install();
  await browser.keyboard.press("r");
  await browser.mouse.move(350, 250);
  await browser.mouse.down();
  await browser.mouse.move(550, 400);
  await browser.mouse.up();
  await expect.poll(() => workspace.elements.length).toBeGreaterThan(0);
  await live.page().clock.runFor(16_000);
  await expect(screen.getByText("Question 2:", { exact: false })).toBeVisible();
  expect(workspace.requests[1]).toContain("input_image");
  expect(workspace.requests[1]).toContain("rectangle");
  expect(workspace.requests[1]).toContain("added");
  await screen.getByRole("button", "Zoom in").tap();
  await live.page().clock.runFor(16_000);
  expect(workspace.requests).toHaveLength(2);
  await screen
    .getByLabel("Your answer")
    .fill("I would replicate the database across availability zones.");
  await screen.getByRole("button", "Send answer").tap();
  await expect(screen.getByText("Question 3:", { exact: false })).toBeVisible();
  expect(workspace.requests[2]).toContain("replicate the database");
  await app.screenshot("interviewer-drawing-and-answer");
});

test("pausing holds drawing changes until the interview resumes", async ({
  app,
  screen,
  browser,
  workspace,
}) => {
  await app.open("/d/practice");
  await screen.getByRole("button", "Open interviewer").tap();
  await screen.getByRole("button", "Start interview").tap();
  await expect(screen.getByText("Question 1:", { exact: false })).toBeVisible();
  await live.page().clock.install();
  await screen.getByRole("button", "Pause interviewer").tap();
  await browser.keyboard.press("r");
  await browser.mouse.move(350, 250);
  await browser.mouse.down();
  await browser.mouse.move(550, 400);
  await browser.mouse.up();
  await expect.poll(() => workspace.elements.length).toBeGreaterThan(0);
  await live.page().clock.runFor(16_000);
  expect(workspace.requests).toHaveLength(1);
  await screen.getByRole("button", "Resume interview").tap();
  await expect(screen.getByText("Question 2:", { exact: false })).toBeVisible();
  expect(workspace.requests[1]).toContain("rectangle");
});

test("a failed model response can be retried without losing the conversation", async ({
  app,
  screen,
  workspace,
}) => {
  workspace.failResponse = true;
  await app.open("/d/practice");
  await screen.getByRole("button", "Open interviewer").tap();
  await screen.getByRole("button", "Start interview").tap();
  await expect(screen.getByRole("button", "Retry response")).toBeVisible();
  workspace.failResponse = false;
  await screen.getByRole("button", "Retry response").tap();
  await expect(screen.getByText("Question 2:", { exact: false })).toBeVisible();
  await expect(screen.getByRole("button", "Retry response")).toHaveCount(0);
});

test("the interviewer is usable from the mobile canvas menu", async ({ app, screen, browser }) => {
  await browser.setViewport({ width: 390, height: 844 });
  await app.open("/d/practice");
  await screen.getByRole("button", "Canvas menu").tap();
  await screen.getByRole("menuitem", "Interviewer").tap();
  await screen.getByRole("button", "Start interview").tap();
  await expect(screen.getByText("Question 1:", { exact: false })).toBeVisible();
  await screen.getByLabel("Your answer").fill("The target is one million requests per day.");
  await screen.getByRole("button", "Send answer").tap();
  await expect(screen.getByText("Question 2:", { exact: false })).toBeVisible();
  await app.screenshot("mobile-interviewer");
});

test("the fixed model starts an interview without model discovery", async ({
  app,
  screen,
  workspace,
}) => {
  workspace.failModels = true;
  await app.open("/d/practice");
  await screen.getByRole("button", "Open interviewer").tap();
  await expect(screen.getByRole("button", "Start interview")).toBeEnabled();
  await screen.getByRole("button", "Start interview").tap();
  await expect(screen.getByText("Question 1:", { exact: false })).toBeVisible();
  expect(workspace.modelRequests).toBe(0);
  expect(workspace.requests).toHaveLength(1);
  expect(workspace.requests[0]).toContain('"model":"gpt-5.5"');
  await app.screenshot("fixed-model-interview");
});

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
  await workspace.disconnect();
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

test("a failed interview export preserves the saved scene and reload warns about offline edits", async ({
  app,
  screen,
  browser,
  workspace,
}) => {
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

  // Interrupt Excalidraw's JPEG export at the browser boundary.
  await page.evaluate(() => {
    HTMLCanvasElement.prototype.toBlob = () => {
      throw new Error("Interrupted screenshot");
    };
  });
  await screen.getByRole("button", "Open interviewer").tap();
  await screen.getByRole("button", "Start interview").tap();
  await expect(screen.getByText("Interrupted screenshot", { exact: false })).toBeVisible();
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
  });
}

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
    await workspace.disconnect(code, reason);
    await expect(screen.getByText(status, { exact: false })).toBeVisible();
    await app.screenshot(`close-${code}`);
    await expect(screen.getByText("no longer available", { exact: false })).toHaveCount(0);
    await expect.poll(() => workspace.connections, { timeout: 10_000 }).toBe(2);
  });
}
