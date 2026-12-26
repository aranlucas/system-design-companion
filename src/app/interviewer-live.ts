import { z } from "zod/mini";

const answerSchema = z.object({ type: z.literal("answer"), sdp: z.string() });
const eventSchema = z.object({ type: z.string(), delta: z.optional(z.string()) });

interface LiveOptions {
  id: string;
  player: HTMLAudioElement;
  signal: AbortSignal;
  onTranscript: (speaker: "You" | "Interviewer", delta: string) => void;
  onEnd: (error?: string) => void;
}

export async function connectInterviewer({ id, player, signal, onTranscript, onEnd }: LiveOptions) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Microphone access is unavailable in this browser.");
  }

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const microphone = stream.getAudioTracks()[0];

  if (!microphone) {
    throw new Error("No microphone is available.");
  }

  let peer: RTCPeerConnection | undefined;
  let channel: RTCDataChannel | undefined;
  let closing = false;
  let closed = false;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  const ended = new AbortController();

  const release = (error?: string) => {
    if (closed) {
      return;
    }

    closed = true;
    ended.abort();
    clearTimeout(closeTimer);
    signal.removeEventListener("abort", abort);
    microphone.stop();
    channel?.close();
    peer?.close();
    player.srcObject = null;
    onEnd(error);
  };

  const abort = () => release();

  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", abort, { once: true });
    microphone.enabled = false;
    const connection = new RTCPeerConnection();
    peer = connection;
    connection.addTrack(microphone, stream);
    const events = connection.createDataChannel("events");
    channel = events;
    connection.addEventListener("track", ({ track }) => {
      if (track.kind === "audio" && !closed) {
        player.srcObject = new MediaStream([track]);
      }
    });
    connection.addEventListener("connectionstatechange", () => {
      if (["failed", "closed"].includes(connection.connectionState)) {
        release("The GPT-Live connection ended.");
      }
    });

    events.addEventListener("close", () =>
      release(closing ? undefined : "The GPT-Live connection ended."),
    );
    events.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
      const message = z.string().safeParse(data);

      if (closed || !message.success) {
        return;
      }

      let payload: unknown;

      try {
        payload = JSON.parse(message.data);
      } catch {
        return;
      }

      const event = eventSchema.safeParse(payload);

      if (!event.success) {
        return;
      }

      const { type, delta } = event.data;

      if (type === "session.closed") {
        release();
      } else if (type === "error") {
        release("The GPT-Live session reported an error.");
      } else if (delta && type === "session.input_transcript.delta") {
        onTranscript("You", delta);
      } else if (delta && type === "session.output_transcript.delta") {
        onTranscript("Interviewer", delta);
      }
    });

    const setup = AbortSignal.any([ended.signal, AbortSignal.timeout(20_000)]);

    const opened = new Promise<void>((resolve) => {
      events.addEventListener("open", () => resolve(), { signal: setup, once: true });
    });

    await Promise.race([
      new Promise<never>((_resolve, reject) => {
        setup.addEventListener("abort", () => reject(new Error("Could not connect to GPT-Live.")), {
          once: true,
        });
      }),
      (async () => {
        await connection.setLocalDescription(await connection.createOffer());

        if (connection.iceGatheringState !== "complete") {
          await new Promise<void>((resolve) => {
            connection.addEventListener(
              "icegatheringstatechange",
              () => {
                if (connection.iceGatheringState === "complete") {
                  resolve();
                }
              },
              { signal: setup },
            );
          });
        }

        setup.throwIfAborted();

        const response = await fetch(`/api/d/${encodeURIComponent(id)}/interview`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sdp: connection.localDescription?.sdp }),
          signal: setup,
        });

        if (!response.ok) {
          const error = z
            .object({ error: z.string() })
            .safeParse(await response.json().catch(() => null));

          throw new Error(
            error.success ? error.data.error : "Could not start the GPT-Live session.",
          );
        }

        await connection.setRemoteDescription(answerSchema.parse(await response.json()));
        await opened;
      })(),
    ]);
    setup.throwIfAborted();
    microphone.enabled = true;

    return {
      appendContext(content: string) {
        if (!closed && !closing && events.readyState === "open") {
          events.send(
            JSON.stringify({
              type: "session.thinking.append",
              delegation_id: null,
              content,
            }),
          );
        }
      },
      close() {
        if (closed || closing) {
          return;
        }

        closing = true;
        microphone.enabled = false;

        if (events.readyState === "open") {
          closeTimer = setTimeout(() => release("GPT-Live did not confirm session closure."), 5000);
          events.send(JSON.stringify({ type: "session.close" }));
        } else {
          release();
        }
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}
