import { CanvasRecovery } from "./canvas-recovery.tsx";
import { elementAttribute } from "../shared/element-attributes.ts";
import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";
import { serverMessageSchema } from "../shared/schemas.ts";
import { z } from "zod/mini";
import { errorMessage } from "../shared/errors.ts";
import { useQuery } from "@tanstack/react-query";
import {
  CaptureUpdateAction,
  isInvisiblySmallElement,
  reconcileElements,
  restoreElements,
} from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type {
  Collaborator,
  ExcalidrawImperativeAPI,
  ExcalidrawProps,
  SocketId,
} from "@excalidraw/excalidraw/types";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  FINAL_CLOSE,
  ROOM_CLOSE,
  type ClientMessage,
  type El,
  type ServerMessage,
} from "../shared/protocol.ts";
import { displayName, remember } from "./local.ts";
import { getJson } from "./queries.ts";
import { useCanvasFiles } from "./canvas-files.ts";
import { useCanvasRpc, socketId } from "./canvas-rpc.ts";
import useWebSocket from "partysocket/use-ws";

declare global {
  interface Window {
    excalidrawAPI: ExcalidrawImperativeAPI | null;
  }
}

type CollaboratorUpdate = { -readonly [K in keyof Collaborator]?: Collaborator[K] };

function finalCloseMessage(reason: string) {
  return (
    <CanvasRecovery
      message={
        reason === ROOM_CLOSE.signIn.reason
          ? "Your access to this diagram needs a new sign-in. Sign in from your diagrams, then open it again."
          : "This diagram is no longer available. Return to your diagrams."
      }
    />
  );
}

interface DiagramMetadata {
  id: string;
  name: string;
}

const metadataSchema = z.object({ id: z.string(), name: z.string() });

type ElementSignature = { version: number; versionNonce: number };

function needsSend(element: ExcalidrawElement, synced: Map<string, ElementSignature>) {
  // A click with a drawing tool leaves a zero-size element until it has a size.
  if (!element.isDeleted && isInvisiblySmallElement(element)) {
    return false;
  }

  const previous = synced.get(element.id);

  return (
    !previous ||
    element.version > previous.version ||
    (element.version === previous.version && element.versionNonce < previous.versionNonce)
  );
}

function restoreWireElements(elements: El[]) {
  // SAFETY: restoreElements is Excalidraw's importer/normalizer for serialized elements. This bridge supplies core-validated wire records; callers only consume the library's restored output, not the asserted input.
  const restored = restoreElements(elements as ExcalidrawElement[], null);

  // SAFETY: These library-normalized elements arrived from the server. RemoteExcalidrawElement adds only the provenance brand needed by reconciliation.
  return restored as RemoteExcalidrawElement[];
}

function isDiagramMetadata(value: unknown): value is DiagramMetadata {
  return metadataSchema.safeParse(value).success;
}

function useCanvasEditor(
  id: string,
  loaded: boolean,
  closedReason: string | null,
  flash: (message: string) => void,
) {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);

  const access = useQuery({
    queryKey: ["diagram", id],
    queryFn: ({ signal }) => getJson<DiagramMetadata>(`/api/d/${id}`, signal, isDiagramMetadata),
    retry: 1,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const retryAccess = access.refetch;

  const retry = useCallback(() => {
    api?.updateScene({ appState: { errorMessage: null, isLoading: true } });
    retryAccess().catch((failure) => flash(errorMessage(failure)));
  }, [api, retryAccess, flash]);

  useEffect(() => {
    if (closedReason !== null) {
      api?.updateScene({
        appState: { isLoading: false, errorMessage: finalCloseMessage(closedReason) },
      });

      return;
    }

    api?.updateScene({
      appState: {
        isLoading: !loaded && !access.error,
        errorMessage: access.error ? (
          <CanvasRecovery
            message="Could not open this canvas. Check your connection and sign in as the owner."
            retry={retry}
          />
        ) : null,
      },
    });
  }, [api, loaded, closedReason, access.error, retry]);

  return { api, setApi, hasAccess: access.isSuccess };
}

export function useCanvasRoom(id: string, flash: (message: string) => void) {
  const [name, setName] = useState("…");
  const [peers, setPeers] = useState(1);
  const [loaded, setLoaded] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  /** Why the room closed this tab for good, or null while it may still reconnect. */
  const [closedReason, setClosedReason] = useState<string | null>(null);
  const { api, setApi, hasAccess } = useCanvasEditor(id, loaded, closedReason, flash);
  const synced = useRef(new Map<string, ElementSignature>()); // element id → last signature exchanged with the room
  const pendingSend = useRef<number | null>(null);
  const lastPresence = useRef("");
  const lastPointer = useRef(0);
  const offline = useRef(false);
  // The room refused this tab's edits (4413) and has not confirmed saving them since.
  const [isFull, setIsFull] = useState(false);
  const confirmSave = useRef(false);
  const wsUrl = `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws/${id}`;
  const collaborators = useRef(new Map<SocketId, Collaborator>());
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const ws = useRef<ReturnType<typeof useWebSocket> | null>(null);
  // Publish committed handles before the socket's effects can deliver events.
  useLayoutEffect(() => {
    apiRef.current = api;
    window.excalidrawAPI = api; // handy for debugging from the console

    return () => {
      apiRef.current = null;
      window.excalidrawAPI = null;
    };
  }, [api]);

  /** Excalidraw draws each collaborator's cursor, selection outline and avatar. */
  const setCollaborator = useCallback((peer: SocketId, patch: Partial<Collaborator> | null) => {
    const map = collaborators.current;

    if (patch) {
      map.set(peer, { ...map.get(peer), id: peer, socketId: peer, ...patch });
    } else {
      map.delete(peer);
    }

    apiRef.current?.updateScene({ collaborators: new Map(map) });
  }, []);

  const send = useCallback((m: ClientMessage) => {
    if (ws.current?.readyState === WebSocket.OPEN) {
      ws.current.send(JSON.stringify(m));
    }
  }, []);

  const sendPresence = useCallback(
    (force = false) => {
      const a = apiRef.current;

      if (!a) {
        return;
      }

      const st = a.getAppState();

      const selection = Object.keys(st.selectedElementIds).filter(
        (key) => st.selectedElementIds[key],
      );

      const viewport = {
        x: Math.round(-st.scrollX),
        y: Math.round(-st.scrollY),
        width: Math.round(st.width / st.zoom.value),
        height: Math.round(st.height / st.zoom.value),
        zoom: st.zoom.value,
      };

      const focused = document.hasFocus();
      const username = displayName() || undefined;
      const sig = JSON.stringify([selection, focused, username]);

      if (!force && sig === lastPresence.current) {
        return;
      }

      lastPresence.current = sig;
      send({ type: "presence", selection, viewport, focused, username });
    },
    [send],
  );

  const { heart, showFocus, handleRpc } = useCanvasRpc(apiRef, send, setCollaborator);
  const { uploadFiles, fetchFiles } = useCanvasFiles(id, apiRef, flash);
  // ---------- connection ----------

  // partysocket reconnects with backoff; messages sent while offline are dropped (not
  // queued) because the room re-sends a full init and flush() re-diffs on reconnect.
  const socket = useWebSocket(wsUrl, undefined, {
    enabled: !!api && hasAccess,
    maxEnqueuedMessages: 0,
    shouldReconnectOnClose: (event) => event.code !== FINAL_CLOSE,
    onOpen: () => {
      offline.current = false;
      setIsOffline(false);
      sendPresence(true);
    },
    onClose: (event) => {
      // Peers re-announce themselves on reconnect.
      collaborators.current.clear();
      api?.updateScene({ collaborators: new Map() });
      confirmSave.current = false;

      if (event.code === FINAL_CLOSE) {
        setIsFull(false);
        setIsOffline(false);
        setClosedReason(event.reason);

        return;
      }

      if (event.code === ROOM_CLOSE.elementLimit.code) {
        setIsFull(true);
      }

      if (offline.current) {
        return;
      }

      offline.current = true;
      setIsOffline(true);
    },
    onMessage: (ev) => {
      if (!api) {
        return;
      }

      const msg: ServerMessage = serverMessageSchema.parse(JSON.parse(z.string().parse(ev.data)));

      if (msg.type === "init") {
        setName(msg.name);
        remember({ id, name: msg.name });
        const remote = restoreWireElements(msg.elements);
        const local = api.getSceneElementsIncludingDeleted();

        const merged = local.length ? reconcileElements(local, remote, api.getAppState()) : remote;

        synced.current.clear();

        for (const e of msg.elements) {
          synced.current.set(e.id, { version: e.version, versionNonce: e.versionNonce });
        }

        api.updateScene({
          elements: merged,
          appState: { isLoading: false },
          captureUpdate: CaptureUpdateAction.NEVER,
        });
        fetchFiles();

        // Fitting an empty board would zoom to Excalidraw's 3000% maximum.
        if (!local.length && msg.elements.some((e) => !e.isDeleted)) {
          api.setViewport({
            target: api.getSceneElements(),
            fit: "contain",
            animation: false,
            offsets: { ui: { padding: 48 } },
          });
        }

        if (isFull) {
          // A reconnect alone saves nothing: wait for the room to accept the resend below.
          confirmSave.current = merged.some((element) => needsSend(element, synced.current));
          setIsFull(confirmSave.current);
        }

        setLoaded(true);
        // Push anything drawn while offline.
        scheduleSend();
      } else if (msg.type === "saved") {
        confirmSave.current = false;
        setIsFull(false);
      } else if (msg.type === "rename") {
        setName(msg.name);
        remember({ id, name: msg.name });
      } else if (msg.type === "update") {
        // Like init: agent-built elements may lack fields Excalidraw fills in on restore.
        const merged = reconcileElements(
          api.getSceneElementsIncludingDeleted(),
          restoreWireElements(msg.elements),
          api.getAppState(),
        );

        for (const e of msg.elements) {
          synced.current.set(e.id, { version: e.version, versionNonce: e.versionNonce });
        }

        api.updateScene({
          elements: merged,
          appState: { isLoading: false },
          captureUpdate: CaptureUpdateAction.NEVER,
        });
        fetchFiles();

        if (msg.origin === "agent") {
          flash(
            `Agent updated ${msg.elements.length} element${msg.elements.length === 1 ? "" : "s"}`,
          );
          const changedIds = new Set(msg.elements.map((e) => e.id));

          const changed = merged.filter(
            (e) =>
              changedIds.has(e.id) &&
              !e.isDeleted &&
              !e.customData?.componentPart &&
              !e.customData?.componentLabel,
          );

          const components = changed.filter(
            (e) =>
              !["frame", "arrow", "line"].includes(e.type) && !(e.type === "text" && e.containerId),
          );

          // Prefer actual components over an enlarged frame or a rerouted long connection.
          const targets = components.length ? components : changed;

          const removed = msg.elements.filter(
            (e) =>
              e.isDeleted &&
              !elementAttribute(e, "customData")?.componentPart &&
              !elementAttribute(e, "customData")?.componentLabel &&
              e.type !== "text",
          );

          void showFocus(
            targets.length
              ? targets
              : restoreWireElements(removed.map((e) => ({ ...e, isDeleted: false }))),
            "focus",
          ).catch((failure) => flash(errorMessage(failure)));
        }
      } else if (msg.type === "rpc") {
        handleRpc(msg).catch((failure) => flash(errorMessage(failure)));
      } else if (msg.type === "peers") {
        setPeers(msg.count);
      } else if (msg.type === "collaborator") {
        const { id: peer, selection, username, pointer, button } = msg;
        const update: CollaboratorUpdate = {};

        if (selection) {
          update.username = username;
          update.selectedElementIds = Object.fromEntries(selection.map((e) => [e, true]));
        }

        if (pointer) {
          update.pointer = pointer;
          update.button = button;
        }

        setCollaborator(socketId(peer), update);
      } else if (msg.type === "collaborator_left") {
        setCollaborator(socketId(msg.id), null);
      }
    },
  });

  useLayoutEffect(() => {
    ws.current = socket;

    return () => {
      ws.current = null;
    };
  }, [socket]);

  // ---------- local changes → room ----------

  const flush = () => {
    pendingSend.current = null;
    const a = apiRef.current;

    if (!a || ws.current?.readyState !== WebSocket.OPEN) {
      return;
    }

    uploadFiles();
    const changed: El[] = [];

    for (const e of a.getSceneElementsIncludingDeleted()) {
      if (needsSend(e, synced.current)) {
        changed.push(e);
        synced.current.set(e.id, { version: e.version, versionNonce: e.versionNonce });
      }
    }

    if (changed.length) {
      send({
        type: "update",
        elements: changed,
        ...(confirmSave.current && { confirm: true as const }),
      });
    }
  };

  const scheduleSend = () => {
    pendingSend.current ??= window.setTimeout(flush, 60);
  };

  useEffect(() => {
    // A reload discards the local scene, including edits waiting for reconnect or the send timer.
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const elements = apiRef.current?.getSceneElementsIncludingDeleted();

      if (elements?.some((element) => needsSend(element, synced.current))) {
        event.preventDefault();
      }
    };

    window.addEventListener("beforeunload", onBeforeUnload);
    const onFocus = () => sendPresence(true);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onFocus);
    document.addEventListener("visibilitychange", onFocus);

    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [sendPresence]);

  const onPointerUpdate: NonNullable<ExcalidrawProps["onPointerUpdate"]> = ({
    pointer,
    button,
  }) => {
    const now = performance.now();

    if (now - lastPointer.current < 40) {
      return;
    }

    lastPointer.current = now;
    send({
      type: "pointer",
      pointer: { x: pointer.x, y: pointer.y, tool: pointer.tool },
      button,
    });
  };

  useEffect(
    () => () => {
      if (pendingSend.current !== null) {
        window.clearTimeout(pendingSend.current);
        pendingSend.current = null;
      }
    },
    [],
  );

  return {
    api,
    apiRef,
    setApi,
    name,
    setName,
    peers,
    loaded,
    isOffline,
    isFull,
    heart,
    scheduleSend,
    sendPresence,
    onPointerUpdate,
  };
}
