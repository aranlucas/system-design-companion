import { z } from "zod";
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";

type CursorPreference = "default" | "pointer";

const directLinkSchema = z.object({ url: z.string() });

const legacyLinkSchema = z.object({
  path: z.array(z.string()),
  query: z.array(z.tuple([z.string(), z.string()])),
});

/** Read the documented URL payload and accept the older installed-host representation. */
export function deepLinkUrl(context?: McpUiHostContext): string | undefined {
  const state = context?.["openai/deepLink"];

  const direct = directLinkSchema.safeParse(state);

  if (direct.success) {
    return direct.data.url;
  }

  const legacy = legacyLinkSchema.safeParse(state);

  if (!legacy.success) {
    return undefined;
  }

  const candidate = legacy.data;

  try {
    const path = candidate.path.map(encodeURIComponent).join("/");
    const search = new URLSearchParams(candidate.query).toString();

    return `/${path}${search ? `?${search}` : ""}`;
  } catch {
    return undefined;
  }
}

export function interactionCursor(context: McpUiHostContext): CursorPreference {
  return context["openai/interactionCursor"] === "default" ? "default" : "pointer";
}
