# Agent notes

Run `pnpm ci:check` before calling a change done (about 40 s, no secrets). A fresh machine needs `pnpm exec e2e-web install chromium --with-deps` first. It does not cover real OAuth, model inference, hosted MCP clients, or Cloudflare's own D1, R2 and Durable Object runtime. Report those as unverified.

- **Scripts:** prefer an existing tool's flag, config or plugin, a one-line package script, or a Vitest test. A custom script needs a first comment naming the native option it couldn't use and why, a test, and that comment quoted in the PR.
- **Libraries:** use existing libraries for general-purpose behavior. The PR explains a new dependency, or why a library did not fit. Canvas UI and scene operations use Excalidraw's own menus, panels and export APIs.
- **Tests:** name the behavior and the credible mistake a test catches, with an independently justified expected result. Assert contracts, not implementation. Never delete or weaken a failing test to make the suite pass.

## Canvas UI

Check the exports and props in `node_modules/@excalidraw/excalidraw/dist/types/excalidraw/` (`index.d.ts`, `types.d.ts`) first.

- Style with Excalidraw's CSS tokens (`--island-bg-color`, `--color-primary`, …) and classes. They only work inside `.excalidraw`, so pass our UI as `<Excalidraw>` children or slots, not siblings.
- `<Footer>` is not rendered on mobile, so every footer action also needs a `MainMenu` item.
- `<Footer>` has no leading margin, so our content needs its own `0.6em` gap from the undo/redo buttons.
