import { MAX_CANVAS_MESSAGE_BYTES, type ClientMessage, type El } from "../shared/protocol.ts";

const encoder = new TextEncoder();

const EMPTY_UPDATE = { type: "update", elements: [], confirm: true } satisfies ClientMessage;

const ENVELOPE_BYTES = encoder.encode(JSON.stringify(EMPTY_UPDATE)).byteLength;

/**
 * Serialized `update` messages carrying `elements`, each small enough for the room to read.
 * The room closes the socket on a larger one, and the reconnect would only send it again.
 */
export function updateMessages(
  elements: readonly El[],
  maxBytes = MAX_CANVAS_MESSAGE_BYTES,
): string[] {
  const batches: El[][] = [];
  let bytes = Infinity;

  for (const element of elements) {
    const size = encoder.encode(JSON.stringify(element)).byteLength + 1; // and its comma

    if (bytes + size > maxBytes) {
      batches.push([]);
      bytes = ENVELOPE_BYTES;
    }

    batches.at(-1)?.push(element);
    bytes += size;
  }

  return batches.map((batch) =>
    JSON.stringify({ ...EMPTY_UPDATE, elements: batch } satisfies ClientMessage),
  );
}
