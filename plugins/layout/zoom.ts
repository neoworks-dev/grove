// How far a pane is zoomed: the steps Ctrl + and Ctrl - move between, and reading the zoom a pane
// keeps in its state. Plain functions, so tests need no window.

/** The zoom levels a pane steps through, as browsers do; 1 is the pane as drawn. */
export const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;

/** The field of a pane's state its zoom is kept under. */
export const ZOOM_FIELD = "zoom";

/** Which way a zoom step goes. */
export type ZoomDirection = "in" | "out";

/** The step after `current` in `direction`, or `current` when it is already the last one there. */
export function nextZoom(current: number, direction: ZoomDirection): number {
  if (direction === "in") {
    for (const step of ZOOM_STEPS) {
      if (step > current + 0.001) {
        return step;
      }
    }
    return ZOOM_STEPS[ZOOM_STEPS.length - 1];
  }
  for (let index = ZOOM_STEPS.length - 1; index >= 0; index -= 1) {
    if (ZOOM_STEPS[index] < current - 0.001) {
      return ZOOM_STEPS[index];
    }
  }
  return ZOOM_STEPS[0];
}

/** The zoom a pane's state keeps, or 1 when it keeps none or something that is not a usable zoom. */
export function zoomOfState(state: Record<string, unknown>): number {
  const value = state[ZOOM_FIELD];
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 1;
  }
  return value;
}
