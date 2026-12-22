// What a question about some lines of a file says to the agent. Kept apart from the service so it
// runs under `bun test` on its own.

import type { RowRange } from "../review-comments/model";

/** A question for the agent: what it reads, and the short line the chat shows in its place. */
export interface AskMessage {
  text: string;
  shown: string;
}

/** The lines a question is about, as people count them: `src/a.rs:12` or `src/a.rs:12-14`. */
export function placeLabel(path: string, range: RowRange): string {
  if (range.startRow === range.endRow) {
    return `${path}:${range.startRow + 1}`;
  }
  return `${path}:${range.startRow + 1}-${range.endRow + 1}`;
}

/** The message for a question about quoted lines of a file: where they are, the lines, then the question. */
export function askMessage(path: string, range: RowRange, quoted: readonly string[], question: string): AskMessage {
  const place = placeLabel(path, range);
  const text = [place, "```", ...quoted, "```", question].join("\n");
  return { text, shown: `${place}: ${question}` };
}
