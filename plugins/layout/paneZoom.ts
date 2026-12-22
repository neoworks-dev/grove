// The zoom a pane's content is drawn under, for content that measures itself. svelte-gpui reports
// sizes (`onresize`, `onlayout`) in window pixels, while lengths inside a zoomed pane are in its own
// units, so a width measured there is divided by this before it is laid out against.

import { getContext, setContext } from "svelte";

const KEY = Symbol("paneZoom");

/** What the pane offers: its zoom as it is now. Reactive. */
export interface PaneZoom {
  readonly zoom: number;
}

/** Offers the pane's zoom to the components below. Call while a component is set up. */
export function providePaneZoom(source: PaneZoom): void {
  setContext(KEY, source);
}

/** The zoom of the pane this is drawn in, 1 outside one. Reactive when read in a template or a derivation. */
export function paneZoom(): PaneZoom {
  const source = getContext<PaneZoom | undefined>(KEY);
  if (source === undefined) {
    return { zoom: 1 };
  }
  return source;
}
