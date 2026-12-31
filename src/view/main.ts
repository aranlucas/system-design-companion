import { sceneDataSchema } from "../shared/schemas.ts";
import { errorMessage } from "../shared/errors.ts";
// MCP App view shown for get_scene: a live-ish picture of the shared canvas inside the chat.
import {
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import type { El } from "../shared/protocol.ts";
import { renderScene } from "./render.ts";
import { createViewHost } from "./host.ts";
import { interactionCursor } from "../shared/openai-extensions.ts";

interface SceneData {
  name: string;
  url: string;
  elements: El[];
}

const POLL_MS = 4000;

type ElementConstructor<T extends Element> = new () => T;

function requiredElement<T extends Element>(id: string, ctor: ElementConstructor<T>): T {
  const element = document.querySelector(`#${id}`);

  if (!(element instanceof ctor)) {
    throw new TypeError(`Missing ${id} element`);
  }

  return element;
}

const title = requiredElement("title", Element);

const status = requiredElement("status", Element);

const svg = requiredElement("scene", SVGSVGElement);

const refreshBtn = requiredElement("refresh", HTMLButtonElement);

const openBtn = requiredElement("open", HTMLButtonElement);

const fullBtn = requiredElement("full", HTMLButtonElement);

const host = createViewHost();

let diagram: string | undefined;

let data: SceneData | undefined;

let signature = "";

let displayMode = "inline";

let poll: ReturnType<typeof setInterval> | undefined;

let requestVersion = 0;

let pendingDiagram: string | undefined;

async function load() {
  if (!diagram || pendingDiagram === diagram) {
    return;
  }

  const request = ++requestVersion;
  const requestedDiagram = diagram;
  pendingDiagram = diagram;
  refreshBtn.disabled = true;

  try {
    const res = await host.callTool("render_scene", { diagram: requestedDiagram });

    if (request !== requestVersion) {
      return;
    }

    if (res.isError) {
      throw new TypeError(res.content?.find((c) => c.type === "text")?.text ?? "error");
    }

    data = sceneDataSchema.parse(res.structuredContent);
    const sig = data.elements.map((e) => `${e.id}:${e.version}`).join(",");

    if (sig !== signature) {
      signature = sig;
      renderScene(svg, data.elements);
    }

    title.textContent = data.name;
    openBtn.hidden = false;
    const nodes = data.elements.filter((e) => e.type !== "text" && e.type !== "arrow").length;
    status.textContent = data.elements.length
      ? `${nodes} shapes · updated ${new Date().toLocaleTimeString([], { timeStyle: "short" })}`
      : "The canvas is empty.";
  } catch (e) {
    if (request === requestVersion) {
      status.textContent = `Couldn't load the diagram: ${errorMessage(e)}`;
    }
  } finally {
    if (request === requestVersion) {
      pendingDiagram = undefined;
      refreshBtn.disabled = false;
    }
  }
}

function refresh() {
  load().catch((failure) => {
    status.textContent = errorMessage(failure);
  });
}

function setDisplayMode(mode: string) {
  displayMode = mode;
  document.body.dataset.mode = mode;
  fullBtn.textContent = mode === "fullscreen" ? "Exit full screen" : "Full screen";
  // Follow the canvas live only while it has the user's full attention.
  clearInterval(poll);

  if (mode === "fullscreen") {
    poll = setInterval(refresh, POLL_MS);
  }
}

function setDiagram(link: string) {
  if (link !== diagram) {
    diagram = link;
    data = undefined;
    signature = "";
    svg.replaceChildren();
    title.textContent = "Diagram";
    status.textContent = "Loading…";
    openBtn.hidden = true;
    refresh();
  }
}

function applyContext(ctx: McpUiHostContext) {
  document.documentElement.style.setProperty("--cursor-interaction", interactionCursor(ctx));

  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.body.dataset.theme = ctx.theme;
  }

  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }

  if (ctx.displayMode) {
    setDisplayMode(ctx.displayMode);
  }

  if (ctx.availableDisplayModes) {
    fullBtn.hidden = !ctx.availableDisplayModes.includes("fullscreen");
  }
}

refreshBtn.addEventListener("click", refresh);

openBtn.addEventListener("click", () => {
  if (data) {
    host.openLink(data.url).catch((failure) => {
      status.textContent = errorMessage(failure);
    });
  }
});

fullBtn.addEventListener("click", () => {
  host
    .requestDisplayMode(displayMode === "fullscreen" ? "inline" : "fullscreen")
    .then(({ mode }) => setDisplayMode(mode))
    .catch((failure) => {
      status.textContent = errorMessage(failure);
    });
});

window.addEventListener("pagehide", () => {
  clearInterval(poll);
  host.dispose();
});

void host.start({ onDiagram: setDiagram, onContext: applyContext }).catch((error: Error) => {
  status.textContent = `Couldn't connect to the host: ${error.message}`;
});
