import { expect } from "e2e";
import { test } from "./fixtures.ts";
import { live } from "./web-engine.ts";

function libraryPage(url: string) {
  const params = new URL(url).searchParams;
  const offset = Number(params.get("cursor"));
  const limit = Number(params.get("limit"));
  const end = Math.min(offset + limit, 301);

  return {
    items: Array.from({ length: end - offset }, (_, i) => {
      const id = offset + i;

      return {
        id: String(id),
        name: id === 105 ? "Café edge" : `Board ${id}`,
        createdAt: 301 - id,
      };
    }),
    nextCursor: end < 301 ? String(end) : null,
  };
}

test.beforeEach(async ({ app, browser }) => {
  await browser.route("**/api/diagrams**", (route) =>
    route.fulfill({ json: libraryPage(route.request.url) }),
  );
  await app.open();
});

test("Enter finds an older diagram and clearing keeps the next browse cursor", async ({
  browser,
  screen,
}) => {
  const search = screen.getByLabel("Find a diagram");
  await search.fill("  CAFÉ  ");
  await expect(screen.getByText("No matches in loaded diagrams.")).toBeVisible();
  await browser.keyboard.press("Enter");
  await expect(screen.getByRole("link", /^Café edge /)).toBeVisible();
  await expect(screen.getByText("Showing 1 of 150 loaded")).toBeVisible();
  await screen.getByRole("button", "Clear search").tap();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  await screen.getByRole("button", "Load more diagrams").tap();
  await expect(screen.getByText("200 loaded")).toBeVisible();
  await expect(screen.getByRole("link", /^Board 199 /)).toBeVisible();
});

test("older searches stop at the page budget and distinguish the end of the library", async ({
  screen,
}) => {
  await screen.getByLabel("Find a diagram").fill("missing");

  const older = screen.getByRole("button", "Search older diagrams");
  await older.tap();
  await expect(screen.getByText("Showing 0 of 300 loaded")).toBeVisible();
  await expect(older).toBeEnabled();
  await older.tap();
  await expect(screen.getByText("No diagrams match your search.")).toBeVisible();
  await expect(older).toHaveCount(0);
});

test("Escape cancels the pending page without continuing the search", async ({
  browser,
  screen,
}) => {
  const page = live.page();
  const aborted = page.waitForEvent("requestfailed", (failed) => failed.url().includes("cursor="));
  await browser.route("**/api/diagrams**cursor=*", async (route) => {
    await aborted;
    await route.abort();
  });

  const search = screen.getByLabel("Find a diagram");
  await search.fill("missing");
  const request = page.waitForRequest("**/api/diagrams**cursor=*");
  await browser.keyboard.press("Enter");
  await request;
  await browser.keyboard.press("Escape");
  await aborted;
  await expect(search).toHaveValue("");
  await expect(screen.getByText("50 loaded")).toBeVisible();
  await expect(screen.getByRole("button", "Load more diagrams")).toBeEnabled();
});

test("a failed search page can be retried without losing earlier results", async ({
  browser,
  screen,
}) => {
  const failingPage = "**/api/diagrams**cursor=100";
  await browser.route(failingPage, (route) =>
    route.fulfill({ status: 503, json: { error: "Library unavailable" } }),
  );
  await screen.getByLabel("Find a diagram").fill("café");
  const page = live.page();
  await page.clock.install();
  await browser.keyboard.press("Enter");
  // Advance through the automatic retries before offering a manual retry.
  await expect
    .poll(async () => {
      await page.clock.runFor(2000);

      return page.getByRole("alert").isVisible();
    })
    .toBe(true);
  await expect(screen.getByText("Library unavailable")).toBeVisible();
  await expect(screen.getByText("Showing 0 of 100 loaded")).toBeVisible();
  await browser.unroute(failingPage);
  await screen.getByRole("button", "Retry diagrams").tap();
  await expect(screen.getByRole("link", /^Café edge /)).toBeVisible();
  await expect(screen.getByRole("alert")).toHaveCount(0);
});
