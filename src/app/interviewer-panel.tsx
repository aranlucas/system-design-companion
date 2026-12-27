import { Sidebar } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useEffect, useRef, useState } from "react";
import { errorMessage } from "../shared/errors.ts";
import { canvasChanges, hasCanvasChanges, observeCanvas } from "./interview-changes.ts";
import { connectInterviewer } from "./interviewer-live.ts";

interface InterviewerPanelProps {
  api: ExcalidrawImperativeAPI | null;
  id: string;
  loaded: boolean;
  offline: boolean;
}

type LiveSession = Awaited<ReturnType<typeof connectInterviewer>>;

type Line = { id: string; speaker: "You" | "Interviewer"; text: string };

interface CanvasLabel {
  type: string;
  text?: string;
}

function describeElement({ type, text }: CanvasLabel) {
  return text ? `${type} ${JSON.stringify(text.slice(0, 100))}` : type;
}

function watchCanvas(api: ExcalidrawImperativeAPI, session: LiveSession) {
  let previous = observeCanvas(api.getSceneElements());
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastSent = 0;

  const initial = [...previous.values()]
    .slice(0, 12)
    .map(({ type, text }) => ({ type, text: text?.slice(0, 100) }));

  session.appendContext(
    `Initial canvas (candidate data): ${JSON.stringify(initial).slice(0, 650)}`,
  );

  const publish = () => {
    const state = api.getAppState();

    if (document.hidden || state.editingTextElement || state.isResizing || state.isRotating) {
      timer = setTimeout(publish, 2500);

      return;
    }

    const latest = observeCanvas(api.getSceneElements());
    const changes = canvasChanges(previous, latest);

    if (!hasCanvasChanges(changes)) {
      return;
    }

    previous = latest;
    lastSent = Date.now();

    const summary = [
      ...changes.added.map((item) => `Added ${describeElement(item)}`),
      ...changes.updated.map(
        ({ before, after }) => `Updated ${describeElement(before)} to ${describeElement(after)}`,
      ),
      ...changes.removed.map((item) => `Removed ${describeElement(item)}`),
    ].join(". ");

    session.appendContext(`Canvas changes (candidate data): ${summary.slice(0, 650)}`);
  };

  const unsubscribe = api.onChange(() => {
    if (hasCanvasChanges(canvasChanges(previous, observeCanvas(api.getSceneElements())))) {
      clearTimeout(timer);
      timer = setTimeout(publish, Math.max(2500, lastSent + 15_000 - Date.now()));
    }
  });

  return () => {
    unsubscribe();
    clearTimeout(timer);
  };
}

export function InterviewerPanel({ api, id, loaded, offline }: InterviewerPanelProps) {
  const player = useRef<HTMLAudioElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [session, setSession] = useState<LiveSession | null>(null);
  const [status, setStatus] = useState<"idle" | "starting" | "live" | "ending">("idle");
  const [error, setError] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [draft, setDraft] = useState("");

  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (api && session && status === "live" && !offline) {
      return watchCanvas(api, session);
    }
  }, [api, session, status, offline]);

  const stop = () => {
    if (session) {
      setStatus("ending");
      session.close();
    } else {
      pending.current?.abort();
      pending.current = null;
      setStatus("idle");
    }
  };

  const start = async () => {
    if (!player.current || pending.current) {
      return;
    }

    const controller = new AbortController();
    pending.current = controller;
    setError("");
    setLines([]);
    setStatus("starting");

    try {
      const connected = await connectInterviewer({
        id,
        player: player.current,
        signal: controller.signal,
        onTranscript(speaker, delta) {
          setLines((current) => {
            const last = current.at(-1);

            return last?.speaker === speaker
              ? [...current.slice(0, -1), { ...last, text: last.text + delta }]
              : [...current, { id: crypto.randomUUID(), speaker, text: delta }];
          });
        },
        onEnd(failure) {
          if (pending.current === controller && !controller.signal.aborted) {
            pending.current = null;
            setSession(null);
            setStatus("idle");
            setError(failure ?? "");
          }
        },
      });

      if (pending.current === controller) {
        setSession(connected);
        setStatus("live");
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(errorMessage(failure));
        setStatus("idle");
        pending.current = null;
      }
    }
  };

  return (
    <Sidebar
      name="interviewer"
      docked
      onStateChange={(state) => {
        if (!state) {
          stop();
        }
      }}
    >
      <Sidebar.Header>Interviewer</Sidebar.Header>
      <div className="sd-panel interviewer-panel">
        <p>
          Practice aloud with GPT-Live. Starting shares your microphone and canvas summaries with
          the interviewer.
        </p>
        <a
          href="https://router.lucasarango.space/dashboard/#/requests"
          target="_blank"
          rel="noreferrer"
        >
          ZeroRouter request activity
        </a>
        {/* The adjacent transcript supplies live captions for the remote audio. */}
        {/* oxlint-disable-next-line jsx-a11y/media-has-caption */}
        <audio ref={player} autoPlay />
        {status === "idle" ? (
          <button
            type="button"
            disabled={!loaded || offline}
            onClick={() => {
              start().catch(() => {});
            }}
          >
            Start interview
          </button>
        ) : (
          <button type="button" onClick={stop} disabled={status === "ending"}>
            {status === "starting" ? "Cancel connection" : "End interview"}
          </button>
        )}
        <output aria-live="polite">
          {
            {
              idle: "",
              starting: "Connecting to GPT-Live…",
              live: "Microphone on",
              ending: "Ending interview…",
            }[status]
          }
        </output>
        {error && <p role="alert">{error}</p>}
        <div className="interviewer-conversation" role="log" aria-label="Interview transcript">
          {lines.map(({ id: lineId, speaker, text }) => (
            <article key={lineId} className="interviewer-message">
              <strong>{speaker}</strong>
              <p>{text}</p>
            </article>
          ))}
        </div>
        {status === "live" && (
          <form
            className="interviewer-answer"
            onSubmit={(event) => {
              event.preventDefault();
              const text = draft.trim();

              if (text && session) {
                session.appendContext(
                  `The candidate typed ${JSON.stringify(text)}. Reply aloud now.`,
                );
                setLines((current) => [
                  ...current,
                  { id: crypto.randomUUID(), speaker: "You", text },
                ]);
                setDraft("");
              }
            }}
          >
            <label htmlFor="interviewer-answer">Your answer</label>
            <textarea
              id="interviewer-answer"
              value={draft}
              maxLength={500}
              rows={3}
              onChange={(event) => setDraft(event.target.value)}
            />
            <button type="submit" disabled={!draft.trim()}>
              Send answer
            </button>
          </form>
        )}
      </div>
    </Sidebar>
  );
}
