import { test as base } from "@e2e-dev/web";
import { z } from "zod";
import { MAX_CANVAS_MESSAGE_BYTES } from "../src/shared/protocol.ts";
import { storedElementsSchema } from "../src/shared/schemas.ts";
import { live } from "./web-engine.ts";

export interface MockWorkspace {
  signedIn: boolean;
  failResponse: boolean;
  requests: string[];
  elements: RoomUpdate[];
  remoteElements: z.infer<typeof storedElementsSchema>;
  connections: number;
  /** The room is at its element limit, so it refuses an update that adds an element. */
  full: boolean;
  /** The room answers any update by asking for a new sign-in. */
  signInExpired: boolean;
  /** Updates are lost on the way, so the tab never hears whether they were stored. */
  loseUpdates: boolean;
  disconnect: (code?: number, reason?: string) => Promise<void>;
}

const roomUpdateSchema = z.object({
  type: z.literal("update"),
  elements: storedElementsSchema,
  confirm: z.literal(true).optional(),
});

type RoomUpdate = z.infer<typeof roomUpdateSchema>;

interface WorkspaceFixtures {
  workspace: MockWorkspace;
}

export const test = base.extend<WorkspaceFixtures>({
  // e2e sets fixtures up only for tests that name them; `auto` keeps every
  // journey behind these boundaries, including ones that never read `workspace`.
  workspace: [
    async ({ browser, app }, provide) => {
      const workspace: MockWorkspace = {
        signedIn: true,
        failResponse: false,
        requests: [],
        elements: [],
        remoteElements: [],
        connections: 0,
        full: false,
        signInExpired: false,
        loseUpdates: false,
        disconnect: () => {
          throw new Error("No canvas socket connected");
        },
      };

      await browser.route("**/api/auth/session", (route) =>
        route.fulfill({
          json: { signedIn: workspace.signedIn, authEnabled: true },
        }),
      );
      await browser.route("**/api/auth/login", (route) => {
        workspace.signedIn = true;

        return route.fulfill({ status: 302, headers: { Location: app.baseUrl ?? "/" } });
      });
      await browser.route("**/api/auth/logout", (route) => {
        workspace.signedIn = false;

        return route.fulfill({ status: 204 });
      });
      await browser.route("**/api/d/practice/interview", (route) => {
        workspace.requests.push(route.request.postData ?? "");

        return route.fulfill(
          workspace.failResponse
            ? { status: 502, json: { error: "Voice setup unavailable" } }
            : { json: { type: "answer", sdp: "v=0" } },
        );
      });
      await browser.route("**/api/templates", (route) => route.fulfill({ json: [] }));
      await browser.route("**/api/diagrams**", (route) =>
        route.fulfill({
          json:
            route.request.method === "POST"
              ? { id: "practice", name: "Practice board" }
              : { items: [], nextCursor: null },
        }),
      );
      await browser.route("**/api/d/practice", (route) =>
        route.fulfill({ json: { id: "practice", name: "Practice board" } }),
      );
      // e2e exposes Playwright through surfaceOf for facilities outside its facade.
      await live.context().routeWebSocket("**/ws/practice", (socket) => {
        workspace.connections++;
        workspace.disconnect = (code = 1012, reason = "Controlled reconnect") =>
          socket.close({ code, reason });
        socket.send(
          JSON.stringify({
            type: "init",
            elements: workspace.remoteElements,
            name: "Practice board",
          }),
        );
        socket.onMessage((message) => {
          if (Buffer.byteLength(message) > MAX_CANVAS_MESSAGE_BYTES) {
            return socket.close({ code: 1009, reason: "Message is too large" });
          }

          const parsed = roomUpdateSchema.safeParse(JSON.parse(String(message)));

          if (!parsed.success) {
            return;
          }

          if (workspace.loseUpdates) {
            return;
          }

          if (workspace.signInExpired) {
            return socket.close({ code: 1008, reason: "Sign in again" });
          }

          const stored = new Set(
            [
              ...workspace.remoteElements,
              ...workspace.elements.flatMap((update) => update.elements),
            ].map((element) => element.id),
          );

          if (workspace.full && parsed.data.elements.some((element) => !stored.has(element.id))) {
            return socket.close({ code: 4413, reason: "Diagram element limit reached" });
          }

          workspace.elements.push(parsed.data);

          if (parsed.data.confirm) {
            socket.send(JSON.stringify({ type: "saved" }));
          }
        });
      });
      await provide(workspace);
    },
    { auto: true },
  ],
});
