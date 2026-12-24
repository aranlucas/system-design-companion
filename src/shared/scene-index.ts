import { elementAttribute } from "./element-attributes.ts";
import type { El } from "./protocol.ts";

/** Fields the index is built from. Changing any other field leaves it valid. */
export const INDEXED_FIELDS = [
  "type",
  "index",
  "isDeleted",
  "groupIds",
  "customData",
  "containerId",
] as const satisfies (keyof El)[];

const byIndex = (a: El, b: El) =>
  (a.index ?? "") < (b.index ?? "") ? -1 : (a.index ?? "") > (b.index ?? "") ? 1 : 0;

/**
 * Lookups over a scene's live elements. Without it, finding one icon's caption sorts and
 * validates the whole board, and most operations do that once per icon.
 */
export class SceneIndex {
  /** Live elements in z-order. */
  readonly live: El[] = [];
  private parts = new Map<string, El[]>();
  private captions = new Map<string, El>();
  private icons = new Map<string, El>();
  private labels = new Map<string, El>();

  constructor(elements: Iterable<El>) {
    const live = [...elements].filter((e) => !e.isDeleted);

    // Labels go by insertion order and everything else by z-order; the first match wins.
    for (const el of live) {
      this.addLabel(el);
    }

    for (const el of live.toSorted(byIndex)) {
      this.addToGroups(el);
      this.live.push(el);
    }
  }

  /** Add a live element that is new to the scene and above everything in it. */
  append(el: El) {
    this.addLabel(el);
    this.addToGroups(el);
    this.live.push(el);
  }

  /** The artwork pieces in a group. */
  partsIn(group: string): readonly El[] {
    return this.parts.get(group) ?? [];
  }

  /** The caption under the icon in a group. */
  captionIn(group: string): El | undefined {
    return this.captions.get(group);
  }

  /** The icon node whose own (outermost) group this is. */
  iconIn(group: string): El | undefined {
    return this.icons.get(group);
  }

  /** The text whose container is `id`. */
  labelIn(id: string): El | undefined {
    return this.labels.get(id);
  }

  private addLabel(el: El) {
    const container = el.type === "text" ? elementAttribute(el, "containerId") : undefined;

    if (container && !this.labels.has(container)) {
      this.labels.set(container, el);
    }
  }

  private addToGroups(el: El) {
    const data = elementAttribute(el, "customData");

    if (!data?.componentPart && !data?.componentLabel && !data?.icon) {
      return;
    }

    const groups = elementAttribute(el, "groupIds") ?? [];

    for (const group of new Set(groups)) {
      if (data.componentPart) {
        const parts = this.parts.get(group);

        if (parts) {
          parts.push(el);
        } else {
          this.parts.set(group, [el]);
        }
      }

      if (data.componentLabel && !this.captions.has(group)) {
        this.captions.set(group, el);
      }
    }

    const own = groups.at(-1);

    if (data.icon && own && !this.icons.has(own)) {
      this.icons.set(own, el);
    }
  }
}
