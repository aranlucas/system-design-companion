import { expect, it } from "vitest";
import { updateMessages } from "@/app/update-messages.ts";
import type { El } from "@/shared/protocol.ts";
import { MAX_CANVAS_MESSAGE_BYTES } from "@/shared/protocol.ts";
import { socketMessageSchema } from "@/worker/socket-schema.ts";

const text = (id: string, label: string): El => ({
  id,
  type: "text",
  x: 0,
  y: 0,
  width: 100,
  height: 25,
  version: 1,
  versionNonce: 1,
  isDeleted: false,
  text: label,
});

const idsIn = (message: string) => {
  const parsed = socketMessageSchema.parse(JSON.parse(message));

  return parsed.type === "update" ? parsed.elements.map((element) => element.id) : [];
};

const sizeOf = (message: string) => new TextEncoder().encode(message).byteLength;

it("splits a large update into messages the room reads, keeping every element in order", () => {
  // Three bytes a character, so counting characters would overshoot the limit.
  const elements = Array.from({ length: 1000 }, (_, i) => text(`e${i}`, "\u6F22".repeat(500)));
  const messages = updateMessages(elements);

  expect(messages.length).toBeGreaterThan(1);
  expect(Math.max(...messages.map(sizeOf))).toBeLessThanOrEqual(MAX_CANVAS_MESSAGE_BYTES);
  expect(messages.flatMap(idsIn)).toEqual(elements.map((element) => element.id));
});

it("keeps an ordinary update in one message and sends nothing for no changes", () => {
  expect(updateMessages([text("a", "A"), text("b", "B")]).map(idsIn)).toEqual([["a", "b"]]);
  expect(updateMessages([])).toEqual([]);
});

it("fills a message exactly to the limit", () => {
  const elements = [text("a", "A"), text("b", "B")];
  const [whole] = updateMessages(elements);

  expect(updateMessages(elements, sizeOf(whole) + 1)).toHaveLength(1);
  expect(updateMessages(elements, sizeOf(whole) - 1)).toHaveLength(2);
});
