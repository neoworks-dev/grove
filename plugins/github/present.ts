// How the GitHub pane words and colours things, as pure functions so they run under `bun test`.

import { relativeTime } from "../git-gutter/changes";
import type { CheckState, ItemKind, ItemState, ReviewEvent, ReviewState } from "./model";
import type { PendingWrite } from "./service";

/** The word an item's tag says. */
export function stateWord(state: ItemState): string {
  if (state === "open") {
    return "Open";
  }
  if (state === "closed") {
    return "Closed";
  }
  if (state === "merged") {
    return "Merged";
  }
  return "Draft";
}

/** The word for how a check stands. */
export function checkWord(state: CheckState): string {
  if (state === "passing") {
    return "Passing";
  }
  if (state === "failing") {
    return "Failing";
  }
  if (state === "skipped") {
    return "Skipped";
  }
  return "Running";
}

/** "1 check", "3 checks". */
export function checkCountWord(count: number): string {
  if (count === 1) {
    return "1 check";
  }
  return `${count} checks`;
}

/** The sentence for what a review decided. */
export function reviewWord(state: ReviewState): string {
  if (state === "approved") {
    return "approved";
  }
  if (state === "changes requested") {
    return "requested changes";
  }
  if (state === "dismissed") {
    return "had a review dismissed";
  }
  if (state === "pending") {
    return "has a pending review";
  }
  return "commented";
}

/** How long ago an ISO time was, or an empty string when it is not one. */
export function agoOf(iso: string, nowMilliseconds: number): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) {
    return "";
  }
  return relativeTime(then, nowMilliseconds);
}

/** "1 comment", "3 comments". */
export function commentCount(count: number): string {
  if (count === 1) {
    return "1 comment";
  }
  return `${count} comments`;
}

/** The text and background colours of a label pill from the label's own colour (six hex digits). */
export function labelColors(hex: string, fallbackText: string): { text: string; background: string } {
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) {
    return { text: fallbackText, background: "#ffffff1a" };
  }
  const red = parseInt(hex.slice(0, 2), 16);
  const green = parseInt(hex.slice(2, 4), 16);
  const blue = parseInt(hex.slice(4, 6), 16);
  const brightness = (red * 299 + green * 587 + blue * 114) / 1000;
  let text = `#${hex}`;
  // A label colour too dark to read on the pane is drawn in the pane's own text colour.
  if (brightness < 90) {
    text = fallbackText;
  }
  return { text, background: `#${hex}2e` };
}

/** "issue" or "pull request", for sentences about an item. */
export function kindNoun(kind: ItemKind): string {
  if (kind === "pull") {
    return "pull request";
  }
  return "issue";
}

/** The label of the button that asks to close or reopen an item, or null when it cannot be done (a merged pull request). */
export function stateActionLabel(kind: ItemKind, state: ItemState): string | null {
  if (state === "merged") {
    return null;
  }
  if (state === "closed") {
    return `Reopen ${kindNoun(kind)}`;
  }
  return `Close ${kindNoun(kind)}`;
}

/** The question a confirmation asks before a write runs. */
export function writeQuestion(pending: PendingWrite, repo: string, number: number, kind: ItemKind): string {
  if (pending.kind === "comment") {
    return `Post this comment on ${repo}#${number}?`;
  }
  if (pending.kind === "review") {
    return reviewQuestion(pending, `${repo}#${number}`);
  }
  if (pending.state === "closed") {
    return `Close ${kindNoun(kind)} ${repo}#${number}?`;
  }
  return `Reopen ${kindNoun(kind)} ${repo}#${number}?`;
}

/** The label of the button that confirms a write. */
export function writeConfirmLabel(pending: PendingWrite, kind: ItemKind): string {
  if (pending.kind === "comment") {
    return "Post comment";
  }
  if (pending.kind === "review") {
    return reviewEventWord(pending.event, "Submit review");
  }
  if (pending.state === "closed") {
    return `Close ${kindNoun(kind)}`;
  }
  return `Reopen ${kindNoun(kind)}`;
}

/** What a review decides, in the words of the buttons: Approve, Comment and Request changes. */
export function reviewEventWord(event: ReviewEvent, commentWord: string): string {
  if (event === "APPROVE") {
    return "Approve";
  }
  if (event === "REQUEST_CHANGES") {
    return "Request changes";
  }
  return commentWord;
}

/** The question a review's confirmation asks: what it decides, and how many comments on lines go with it. */
function reviewQuestion(pending: Extract<PendingWrite, { kind: "review" }>, target: string): string {
  const carries = reviewCarries(pending.comments.length);
  if (pending.event === "APPROVE") {
    return `Approve ${target}${carries}?`;
  }
  if (pending.event === "REQUEST_CHANGES") {
    return `Request changes on ${target}${carries}?`;
  }
  return `Submit your review of ${target}${carries}?`;
}

/** " with 2 comments on lines", or nothing when there are none. */
function reviewCarries(count: number): string {
  if (count === 0) {
    return "";
  }
  if (count === 1) {
    return " with 1 comment on a line";
  }
  return ` with ${count} comments on lines`;
}

/** The lines a confirmation shows under its question, for a write that has more to say than one line. */
export function writePreview(pending: PendingWrite, limit: number): string[] {
  if (pending.kind === "comment") {
    return [commentPreview(pending.body, limit)];
  }
  if (pending.kind === "state") {
    return [];
  }
  return reviewPreview(pending, limit);
}

/** How many comments a review's confirmation lists by place before it says "and 3 more". */
const PREVIEW_COMMENTS = 4;

/** What a review's confirmation shows: its text, each comment's place, and those left out. */
function reviewPreview(pending: Extract<PendingWrite, { kind: "review" }>, limit: number): string[] {
  const lines: string[] = [];
  if (pending.body !== "") {
    lines.push(commentPreview(pending.body, limit));
  }
  for (const comment of pending.comments.slice(0, PREVIEW_COMMENTS)) {
    lines.push(`${commentPlace(comment)}  ${commentPreview(comment.body, limit - 20)}`);
  }
  const hidden = pending.comments.length - PREVIEW_COMMENTS;
  if (hidden > 0) {
    lines.push(`and ${hidden} more`);
  }
  if (pending.leftOut === 1) {
    lines.push("1 more comment stays local: its lines are not as the pull request has them.");
  }
  if (pending.leftOut > 1) {
    lines.push(`${pending.leftOut} more comments stay local: their lines are not as the pull request has them.`);
  }
  return lines;
}

/** The lines a comment is on as people count them: `src/a.ts:12` or `src/a.ts:12-14`. */
export function commentPlace(comment: { path: string; startLine: number; line: number }): string {
  if (comment.startLine === comment.line) {
    return `${comment.path}:${comment.line}`;
  }
  return `${comment.path}:${comment.startLine}-${comment.line}`;
}

/** The first line of a comment, cut to a length that fits a confirmation. */
export function commentPreview(body: string, limit: number): string {
  const firstLine = body.trim().split("\n")[0];
  if (firstLine.length <= limit) {
    return firstLine;
  }
  return `${firstLine.slice(0, limit - 1)}…`;
}
