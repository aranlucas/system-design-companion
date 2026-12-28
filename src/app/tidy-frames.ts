interface TidyElement {
  id: string;
  type: string;
  frameId: string | null;
}

// The endpoint treats [] as the whole diagram and [null] as the top level.
// Return null when a selection no longer matches any live elements.
export function tidyFrames(
  elements: readonly TidyElement[],
  selection: Readonly<Record<string, boolean>>,
): (string | null)[] | null {
  const selected = new Set(Object.keys(selection).filter((id) => selection[id]));

  if (!selected.size) {
    return [];
  }

  const frames = new Set<string | null>();

  for (const element of elements) {
    if (selected.has(element.id)) {
      frames.add(element.type === "frame" ? element.id : element.frameId);
    }
  }

  return frames.size ? [...frames] : null;
}
