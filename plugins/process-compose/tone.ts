// The theme colour of each tone a status has.

import { colors } from "../theme/tokens";
import type { Tone } from "./model";

/** The colour of a tone in the active theme. */
export function toneColor(tone: Tone): string {
  if (tone === "good") {
    return colors.green;
  }
  if (tone === "waiting") {
    return colors.amber;
  }
  if (tone === "bad") {
    return colors.red;
  }
  return colors.dim;
}
