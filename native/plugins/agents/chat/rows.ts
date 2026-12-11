// The chat's items as the rows the list draws. A turn is a user's message and what the agent did
// for it. While it runs, its items show as they come, consecutive tool calls merged into groups.
// When it is done, everything between the message and the agent's last reply folds under a
// "Worked for 3m 43s" row, closed unless opened; a turn that failed or was stopped never folds,
// and the last reply comes with the files the turn changed. Ported from neo-gui
// (neoworks-harness apps/gui, transcript/rows.ts). Plain functions, so they are tested without a
// window.

import type { Block, ViewItem } from "@suite/protocol/types";
import { imagesOf } from "./components";
import { duration } from "./format";
import type { Timeline, TurnInfo } from "./timeline";
import { changedFiles, classify, isAllowedPermission, isPlanCall, type FileChange, type WorkEntry } from "./work";

export type Row =
  /** An item drawn as it is: the user's message, a notice. */
  | { kind: "item"; key: string; item: ViewItem }
  /**
   * The agent's reply; the last of a finished turn is `final`, with the files the turn changed.
   * `split`: its text is drawn by the `prose` rows before it, and this row is what goes under it.
   */
  | { kind: "message"; key: string; item: ViewItem; final: boolean; changes: FileChange[]; at?: number; split?: boolean }
  /** One top-level block of a reply's text (splitMessages), so the list builds only those in view. */
  | { kind: "prose"; key: string; ref: string; block: Block; first: boolean; label?: string }
  /** Consecutive tool calls (and thoughts) of one turn. */
  | { kind: "work"; key: string; entries: WorkEntry[]; live: boolean }
  /** The header of a finished turn's work. */
  | { kind: "fold"; key: string; foldKey: string; open: boolean; label: string }
  /** The note that the user stopped a turn. */
  | { kind: "stopped"; key: string; label: string }
  /** The running turn's bar. */
  | { kind: "working"; key: string };

export type RowKind = Row["kind"];

export interface RowsInput {
  items: readonly ViewItem[];
  timeline: Timeline;
  /** The session's directory, which paths are shown relative to. */
  cwd: string;
  /** Whether a turn is running now; it is the last one. */
  running: boolean;
  /** Whether the fold of a turn is open. */
  isOpen: (foldKey: string) => boolean;
}

/**
 * Work that is never folded in with other work: what was asked and planned, an edit (what was
 * written stays in sight), a command (each says what it was for) and a thought (the agent's
 * reasoning between calls, read in the flow of the turn).
 */
const ALONE: ReadonlySet<WorkEntry["kind"]> = new Set(["question", "plan", "edit", "command", "thought"]);
/** Finished calls in a row fold into one row from this many on. */
export const GROUP_MIN = 3;
/** Reads alone fold sooner, into "Read 2 files": a file the agent looked at says little on its own. */
export const READS_MIN = 2;

const NONE: FileChange[] = [];
const NO_ENTRIES: WorkEntry[] = [];

/** One item of a turn, as the rows will draw it. */
type Part = { type: "message"; item: ViewItem } | { type: "notice"; item: ViewItem } | { type: "work"; item: ViewItem; entry: WorkEntry };

interface Turn {
  user?: ViewItem;
  body: ViewItem[];
}

/** What the daemon says when an app connects, comes back, updates or goes, and when the agent moves between apps. */
const APP_NOTICE = /^(now in \S+|\S+ connected \(v\d+\)|\S+ is back \(v\d+\)|\S+ updated \(v\d+\)|\S+ disconnected)/;

/** Whether an item is one of those notices, which say nothing a reader of the chat needs: the panes are the apps. */
export function isAppNotice(item: ViewItem): boolean {
  if (item.kind !== "notice" || item.component.type !== "text") {
    return false;
  }
  const first = item.component.blocks[0];
  if (first === undefined || first.type !== "paragraph") {
    return false;
  }
  return APP_NOTICE.test(first.spans.map((span) => span.text).join(""));
}

/** Splits the items at each user message; whatever comes before the first forms a turn without one. */
function splitTurns(items: readonly ViewItem[]): Turn[] {
  const turns: Turn[] = [];
  for (const item of items) {
    if (item.kind === "user") {
      turns.push({ user: item, body: [] });
      continue;
    }
    let turn = turns.at(-1);
    if (turn === undefined) {
      turn = { body: [] };
      turns.push(turn);
    }
    turn.body.push(item);
  }
  return turns;
}

/** What the timeline knows about a turn, by its user message. */
function turnInfo(turn: Turn, timeline: Timeline): TurnInfo | undefined {
  if (turn.user === undefined) {
    return undefined;
  }
  return timeline.turns.get(turn.user.ref);
}

/** The part of a tool call or thought, or undefined for one that is not drawn: a plan's call, an allowed permission. */
function workPart(item: ViewItem, writing: boolean, active: boolean, input: RowsInput): Part | undefined {
  const facts = input.timeline.facts.get(item.ref);
  if (isPlanCall(item, facts) || isAllowedPermission(item)) {
    return undefined;
  }
  const stamp = input.timeline.stamps.get(item.ref);
  let at: number | undefined;
  if (stamp !== undefined) {
    at = stamp.first;
  }
  return { type: "work", item, entry: classify(item, { facts, cwd: input.cwd, active, writing, at }) };
}

/** A turn's body as the parts the rows draw. */
function partsOf(turn: Turn, active: boolean, input: RowsInput): Part[] {
  const parts: Part[] = [];
  turn.body.forEach((item, index) => {
    if (item.kind === "agent") {
      parts.push({ type: "message", item });
      return;
    }
    if (item.kind === "notice") {
      parts.push({ type: "notice", item });
      return;
    }
    if (item.kind !== "tool" && item.kind !== "thought") {
      return;
    }
    const writing = active && index === turn.body.length - 1;
    const part = workPart(item, writing, active, input);
    if (part !== undefined) {
      parts.push(part);
    }
  });
  return parts;
}

/** Collects work entries into rows: a run of finished calls folds into one row, the rest stand alone. */
class WorkGrouper {
  private group: WorkEntry[] = [];

  constructor(private readonly rows: Row[]) {}

  /** One row of entries. */
  row(entries: WorkEntry[]): void {
    const first = entries[0];
    if (first === undefined) {
      return;
    }
    this.rows.push({ kind: "work", key: `work:${first.id}`, entries, live: entries.some((entry) => entry.live) });
  }

  /** Adds an entry: alone when its kind stands alone, else to the group. */
  add(part: Extract<Part, { type: "work" }>): void {
    // A read that brought a picture back shows the picture: it stands alone too.
    const picture = part.entry.kind === "read" && imagesOf(part.item.component).length > 0;
    if (ALONE.has(part.entry.kind) || picture) {
      this.flush();
      this.row([part.entry]);
      return;
    }
    this.group.push(part.entry);
  }

  /** Ends the group: one row from GROUP_MIN finished calls on; fewer, or one still going, each on their own. */
  flush(): void {
    let min = GROUP_MIN;
    if (this.group.every((entry) => entry.kind === "read")) {
      min = READS_MIN;
    }
    const live = this.group.some((entry) => entry.live);
    if (this.group.length >= min && !live) {
      this.row(this.group);
    } else {
      for (const entry of this.group) {
        this.row([entry]);
      }
    }
    this.group = [];
  }
}

/** The row of a notice: "You stopped after 12s" for the notice of a turn the user cancelled. */
function noticeRow(item: ViewItem, info: TurnInfo | undefined): Row {
  if (info === undefined || info.noticeRef !== item.ref || info.stopReason !== "cancelled") {
    return { kind: "item", key: item.ref, item };
  }
  let endedAt = info.startedAt;
  if (info.endedAt !== undefined) {
    endedAt = info.endedAt;
  }
  return { kind: "stopped", key: `stopped:${item.ref}`, label: `You stopped after ${duration(endedAt - info.startedAt)}` };
}

/** The rows of parts that are drawn in place, tool calls merged into groups. */
function bodyRows(parts: readonly Part[], finalAt: number, changes: FileChange[], input: RowsInput, turn: Turn): Row[] {
  const rows: Row[] = [];
  const grouper = new WorkGrouper(rows);
  const info = turnInfo(turn, input.timeline);
  parts.forEach((part, index) => {
    if (part.type === "work") {
      grouper.add(part);
      return;
    }
    grouper.flush();
    if (part.type === "notice") {
      rows.push(noticeRow(part.item, info));
      return;
    }
    const final = index === finalAt;
    let finalChanges = NONE;
    if (final) {
      finalChanges = changes;
    }
    const stamp = input.timeline.stamps.get(part.item.ref);
    let at: number | undefined;
    if (stamp !== undefined) {
      at = stamp.last;
    }
    rows.push({ kind: "message", key: part.item.ref, item: part.item, final, changes: finalChanges, at });
  });
  grouper.flush();
  return rows;
}

/** The index of the last reply of a turn, or -1. */
function lastMessage(parts: readonly Part[]): number {
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    if (parts[index]?.type === "message") {
      return index;
    }
  }
  return -1;
}

/** The work entries among the parts. */
function entriesOf(parts: readonly Part[]): WorkEntry[] {
  const entries: WorkEntry[] = [];
  for (const part of parts) {
    if (part.type === "work") {
      entries.push(part.entry);
    }
  }
  return entries;
}

/** "Worked for 3m 43s": from the turn's first item to its last, as far as the events say. */
function workedLabel(turn: Turn, parts: readonly Part[], input: RowsInput): string {
  const info = turnInfo(turn, input.timeline);
  if (info !== undefined && info.endedAt !== undefined) {
    return `Worked for ${duration(info.endedAt - info.startedAt)}`;
  }
  const lastPart = parts.at(-1);
  if (turn.user === undefined || lastPart === undefined) {
    return "Worked";
  }
  const first = input.timeline.stamps.get(turn.user.ref);
  const last = input.timeline.stamps.get(lastPart.item.ref);
  if (first === undefined || last === undefined || last.last < first.first) {
    return "Worked";
  }
  return `Worked for ${duration(last.last - first.first)}`;
}

/** Whether a turn went wrong: it ended other than normally, or a call in it failed. */
function turnFailed(info: TurnInfo | undefined, parts: readonly Part[]): boolean {
  if (info !== undefined && info.stopReason !== undefined && info.stopReason !== "end_turn") {
    return true;
  }
  return parts.some((part) => part.type === "work" && part.entry.failed && part.entry.kind !== "question");
}

/** The rows of one turn: its message, then its work folded when it is done, then the reply. */
function turnRows(turn: Turn, active: boolean, input: RowsInput): Row[] {
  const rows: Row[] = [];
  if (turn.user !== undefined) {
    rows.push({ kind: "item", key: turn.user.ref, item: turn.user });
  }
  const parts = partsOf(turn, active, input);
  // A finished turn's last reply stands out; while it runs nothing is last yet.
  let finalAt = -1;
  if (!active) {
    finalAt = lastMessage(parts);
  }
  let changes = changedFiles(NO_ENTRIES);
  if (finalAt >= 0) {
    changes = changedFiles(entriesOf(parts));
  }
  let cut = parts.length;
  if (finalAt >= 0) {
    cut = finalAt;
  }
  const foldable = !active && !turnFailed(turnInfo(turn, input.timeline), parts);
  let hidden: Part[] = [];
  if (foldable) {
    hidden = parts.slice(0, cut).filter((part) => part.type !== "notice");
  }
  if (hidden.length === 0 || turn.user === undefined) {
    return [...rows, ...bodyRows(parts, finalAt, changes, input, turn)];
  }
  const foldKey = `fold:${turn.user.ref}`;
  const open = input.isOpen(foldKey);
  rows.push({ kind: "fold", key: foldKey, foldKey, open, label: workedLabel(turn, hidden, input) });
  // What stays in view: notices before the reply, then the reply and what follows it.
  const rest = parts.filter((part, index) => part.type === "notice" || index >= cut);
  const restFinal = rest.findIndex((part) => part === parts[finalAt]);
  if (open) {
    rows.push(...bodyRows(hidden, -1, NONE, input, turn));
  }
  rows.push(...bodyRows(rest, restFinal, changes, input, turn));
  return rows;
}

/** The rows to draw for the session's items. */
export function buildRows(input: RowsInput): Row[] {
  const turns = splitTurns(input.items);
  const rows: Row[] = [];
  turns.forEach((turn, index) => {
    const active = input.running && index === turns.length - 1;
    rows.push(...turnRows(turn, active, input));
  });
  if (input.running) {
    rows.push({ kind: "working", key: "working" });
  }
  return rows;
}

type ProseRow = Extract<Row, { kind: "prose" }>;

/** The prose row of each block, kept while the block is the same object (the daemon keeps them). */
const proseRows = new WeakMap<Block, ProseRow>();

/** The row of one block of a reply, the same object as last time when nothing about it changed. */
function proseRow(item: ViewItem, block: Block, index: number): ProseRow {
  const key = `${item.ref}/${index}`;
  const first = index === 0;
  let label: string | undefined;
  if (first) {
    label = item.label;
  }
  const known = proseRows.get(block);
  if (known !== undefined && known.key === key && known.label === label) {
    return known;
  }
  const row: ProseRow = { kind: "prose", key, ref: item.ref, block, first };
  if (label !== undefined) {
    row.label = label;
  }
  proseRows.set(block, row);
  return row;
}

/** Whether a reply is plain text: no role or tone that would draw it as a whole. */
function isPlainText(row: Row): boolean {
  if (row.kind !== "message") {
    return false;
  }
  const component = row.item.component;
  return component.type === "text" && component.role === undefined && !component.tone;
}

/**
 * Each reply of plain text as one row per top-level block, then its own row for what goes under
 * it. The list builds only the rows near the window, and a long reply as a single row was laid
 * out whole on every frame while it streamed. Unchanged blocks keep their row objects.
 */
export function splitMessages(rows: readonly Row[]): Row[] {
  const split: Row[] = [];
  for (const row of rows) {
    if (row.kind !== "message" || row.item.component.type !== "text" || !isPlainText(row)) {
      split.push(row);
      continue;
    }
    const item = row.item;
    row.item.component.blocks.forEach((block, index) => split.push(proseRow(item, block, index)));
    split.push({ ...row, split: true });
  }
  return split;
}
