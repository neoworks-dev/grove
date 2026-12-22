// The arithmetic of review threads drawn in the editor: which row a thread hangs under, how tall
// its card is, and what each part of the card says. No host and no state, so it runs under
// `bun test`.

import type { Decoration } from "../editor/service";
import type { ReviewThread, ThreadComment } from "../github/model";
import { wrapText } from "../review-comments/model";

/** The decoration source the threads of a pull request are drawn under. */
export const THREADS_SOURCE = "github.threads";

/** How many lines of a comment's text its card shows before it cuts it off. */
export const COMMENT_LINES = 6;

/** The rows the reply's input takes: a hint and three lines to type in. */
export const REPLY_ROWS = 4;

/** The rows a confirmation takes: the question, and the buttons under it. */
export const CONFIRM_ROWS = 2;

/** Where a thread's write stands: being written, waiting for a confirmation, or on its way. */
export interface Interaction {
  threadId: string;
  /** What the card shows under the comments. */
  step: "reply" | "confirm-reply" | "confirm-resolve";
  /** The reply as typed. */
  text: string;
  /** For `confirm-resolve`: whether the thread is being resolved, or opened again. */
  resolve: boolean;
  running: boolean;
  /** Why the last write failed, empty otherwise. */
  message: string;
}

/** The block key a thread's rows are reported under. */
export function threadBlockKey(threadId: string): string {
  return `thread:${threadId}`;
}

/** The thread a block key names, or null for a key that is not a thread's. */
export function threadIdOfBlockKey(key: string): string | null {
  if (!key.startsWith("thread:")) {
    return null;
  }
  return key.slice("thread:".length);
}

/**
 * The row, counted from zero, a thread hangs under. A thread on removed lines has no row in the
 * file as it is, and is left out. An outdated thread, whose lines the head no longer has, hangs
 * under the line it was written on, which is the nearest the file has to where it belonged.
 */
export function threadRow(thread: ReviewThread): number | null {
  if (thread.side === "LEFT") {
    return null;
  }
  let line = thread.originalLine;
  if (thread.line !== null) {
    line = thread.line;
  }
  if (line < 1) {
    return null;
  }
  return line - 1;
}

/** The lines of a comment's text a card shows: wrapped, and cut with an ellipsis when it is long. */
export function commentLines(comment: ThreadComment): string[] {
  const wrapped = wrapText(comment.body.trim());
  if (wrapped.length <= COMMENT_LINES) {
    return wrapped;
  }
  const shown = wrapped.slice(0, COMMENT_LINES);
  shown[COMMENT_LINES - 1] = `${shown[COMMENT_LINES - 1]}…`;
  return shown;
}

/** How many rows of the file a comment takes in a card: its author's line, then its text. */
export function commentRows(comment: ThreadComment): number {
  return 1 + commentLines(comment).length;
}

/** How many rows a thread's card takes: a header, its comments, and what a write in progress adds. */
export function threadRows(thread: ReviewThread, interaction: Interaction | null): number {
  let rows = 1;
  for (const comment of thread.comments) {
    rows += commentRows(comment);
  }
  if (interaction === null) {
    return rows;
  }
  if (interaction.step === "reply") {
    rows += REPLY_ROWS;
  } else {
    rows += CONFIRM_ROWS;
  }
  if (interaction.message !== "") {
    rows += 1;
  }
  return rows;
}

/** The decorations that make room for the cards of a file's threads and mark their lines in the gutter. */
export function threadDecorations(
  threads: readonly ReviewThread[],
  interaction: Interaction | null,
): Decoration[] {
  const decorations: Decoration[] = [];
  for (const thread of threads) {
    const row = threadRow(thread);
    if (row === null) {
      continue;
    }
    let active: Interaction | null = null;
    if (interaction !== null && interaction.threadId === thread.id) {
      active = interaction;
    }
    let tone: "info" | "hint" = "info";
    if (thread.resolved) {
      tone = "hint";
    }
    decorations.push({ kind: "gutter", start: { row, column: 0 }, mark: "dot", tone });
    decorations.push({
      kind: "block",
      start: { row, column: 0 },
      placement: "below",
      lines: new Array<string>(threadRows(thread, active)).fill(""),
      tone: "filler",
      key: threadBlockKey(thread.id),
    });
  }
  return decorations;
}

/** What the card's header says about the thread: the lines it is on, and whether it is outdated or resolved. */
export function threadTitle(thread: ReviewThread): string {
  const row = threadRow(thread);
  if (row === null) {
    return "Review thread on a removed line";
  }
  return `Review thread on line ${row + 1}`;
}

/** The files of a worktree the threads are on, each with its threads, by path from the repository's root. */
export function threadsByPath(threads: readonly ReviewThread[]): Map<string, ReviewThread[]> {
  const byPath = new Map<string, ReviewThread[]>();
  for (const thread of threads) {
    const there = byPath.get(thread.path);
    if (there === undefined) {
      byPath.set(thread.path, [thread]);
      continue;
    }
    there.push(thread);
  }
  return byPath;
}

/** "3 review threads", "1 review thread". */
export function threadCount(count: number): string {
  if (count === 1) {
    return "1 review thread";
  }
  return `${count} review threads`;
}
