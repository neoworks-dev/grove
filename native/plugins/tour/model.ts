// A guided tour of code, as an agent gives it: an ordered list of stops, each a range of lines
// in a file with what to say about it. The arithmetic here is what the tour service and its card
// share: checking what the agent sent, the lines of a card's text, how tall the card is. No host
// and no state, so it runs under `bun test`.

import type { Decoration } from "../editor/service";
import { wrapText } from "../review-comments/model";

/** The decoration source a tour's card is drawn under. */
export const TOUR_SOURCE = "tour.stop";

/** The most stops one tour may have, so a mistaken call cannot flood the editor. */
export const MAX_STOPS = 50;

/** How many lines of explanation a card shows before it cuts the text off. */
export const EXPLANATION_LINES = 10;

/** The characters of a line of a card's text before it wraps. */
const CARD_LINE_WIDTH = 72;

/** One place of the tour: lines of a file, counted from one, and what is worth saying about them. */
export interface TourStop {
  /** The file, absolute or from the root of the shown worktree. */
  path: string;
  line: number;
  /** The last line of the range; the same as `line` for a single line. */
  endLine: number;
  /** A few words naming the stop; may be empty. */
  title: string;
  explanation: string;
}

/** A tour: a name and its stops in the order they are walked. */
export interface Tour {
  title: string;
  stops: TourStop[];
}

/** The text of a field when it is a string, trimmed, and an empty string otherwise. */
function textOf(value: unknown): string {
  if (typeof value === "string") {
    return value.trim();
  }
  return "";
}

/** A whole number from 1 in a field, or null. */
function lineOf(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    return null;
  }
  return value;
}

/**
 * The tour an agent's call describes, or a sentence saying what is wrong with it, for the agent
 * to read. A stop's last line defaults to its first, and may not come before it.
 */
export function parseTour(args: Record<string, unknown>): Tour | string {
  const stops = args["stops"];
  if (!Array.isArray(stops) || stops.length === 0) {
    return "startTour needs a list of stops, each with a path, a line and an explanation";
  }
  if (stops.length > MAX_STOPS) {
    return `startTour takes at most ${MAX_STOPS} stops, and this has ${stops.length}`;
  }
  const parsed: TourStop[] = [];
  for (let index = 0; index < stops.length; index += 1) {
    const stop = parseStop(stops[index], index + 1);
    if (typeof stop === "string") {
      return stop;
    }
    parsed.push(stop);
  }
  return { title: textOf(args["title"]), stops: parsed };
}

/** One stop from its object, or the sentence for what is wrong with it. */
function parseStop(value: unknown, number: number): TourStop | string {
  if (typeof value !== "object" || value === null) {
    return `stop ${number} is not an object with a path, a line and an explanation`;
  }
  const fields = value as Record<string, unknown>;
  const path = textOf(fields["path"]);
  if (path === "") {
    return `stop ${number} needs a path`;
  }
  const line = lineOf(fields["line"]);
  if (line === null) {
    return `stop ${number} needs a line, counted from 1`;
  }
  let endLine = line;
  if (fields["endLine"] !== undefined && fields["endLine"] !== null) {
    const given = lineOf(fields["endLine"]);
    if (given === null || given < line) {
      return `stop ${number} has an endLine that is not a line at or after its line`;
    }
    endLine = given;
  }
  const explanation = textOf(fields["explanation"]);
  if (explanation === "") {
    return `stop ${number} needs an explanation`;
  }
  return { path, line, endLine, title: textOf(fields["title"]), explanation };
}

/** The lines of a stop's explanation as the card shows them: wrapped, and cut with an ellipsis when long. */
export function explanationLines(stop: TourStop): string[] {
  const wrapped = wrapText(stop.explanation, CARD_LINE_WIDTH);
  if (wrapped.length <= EXPLANATION_LINES) {
    return wrapped;
  }
  const shown = wrapped.slice(0, EXPLANATION_LINES);
  shown[EXPLANATION_LINES - 1] = `${shown[EXPLANATION_LINES - 1]}…`;
  return shown;
}

/** How many rows of the file a stop's card takes: a header, its explanation, and a row of buttons. */
export function stopRows(stop: TourStop): number {
  return 2 + explanationLines(stop).length;
}

/** The lines of a stop as people count them: `src/a.ts:12` or `src/a.ts:12-20`. */
export function stopPlace(stop: TourStop): string {
  if (stop.line === stop.endLine) {
    return `${stop.path}:${stop.line}`;
  }
  return `${stop.path}:${stop.line}-${stop.endLine}`;
}

/** What the card's header says: where the tour is, and the stop's name. */
export function stopHeading(tour: Tour, index: number): string {
  const stop = tour.stops[index];
  let heading = `Stop ${index + 1} of ${tour.stops.length}`;
  if (stop.title !== "") {
    heading = `${heading}: ${stop.title}`;
  }
  return heading;
}

/** The decoration that makes room for the stop's card above its first line. */
export function stopDecorations(stop: TourStop): Decoration[] {
  return [
    {
      kind: "block",
      start: { row: stop.line - 1, column: 0 },
      placement: "above",
      lines: new Array<string>(stopRows(stop)).fill(""),
      tone: "filler",
      key: TOUR_BLOCK_KEY,
    },
  ];
}

/** The block key the stop's card is reported under. */
export const TOUR_BLOCK_KEY = "tour:stop";

/** What an agent is told about where the user is in the tour. */
export function describeStop(tour: Tour, index: number): string {
  const stop = tour.stops[index];
  return `Stop ${index + 1} of ${tour.stops.length}, ${stopPlace(stop)}${describeTitle(stop)}.\n${stop.explanation}`;
}

/** The stop's name for a sentence: ` (Title)`, or nothing. */
function describeTitle(stop: TourStop): string {
  if (stop.title === "") {
    return "";
  }
  return ` (${stop.title})`;
}
