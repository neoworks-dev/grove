// The files a turn changed, as the daemon lists them when the turn ends: an item `f<seq>` whose
// component is a stack of rows, each the file's path, its line counts and a Revert button
// (neoworks-harness daemon/src/view/session-view.ts, turnFiles). The chat draws it as a card of
// its own; anything shaped otherwise is drawn as it is. Plain functions, so they are tested
// without a window.

import type { Component, ViewItem } from "@suite/protocol/types";
import { componentText } from "./components";

/** One file of the list. */
export interface TurnFile {
  /** As the daemon shortened it, to its last two parts. */
  path: string;
  /** The whole path, from the Revert button's arguments, to open the file by; else `path`. */
  fullPath: string;
  /** `+3 −1`, or `new · +3` for a file the turn created. */
  counts: string;
  /** What pressing Revert sends, absent when the row has no Revert. */
  revert?: { action: string; args: unknown };
}

/** The list, with the label the daemon gave it (`changed 2 files +2 −0`). */
export interface TurnFiles {
  label: string;
  files: TurnFile[];
}

/** Whether an item is where the daemon lists a turn's changed files. */
export function isTurnFilesItem(item: ViewItem): boolean {
  return item.kind === "tool" && /^f\d+$/.test(item.ref);
}

/** One row of the list as a file, or undefined for a row shaped otherwise. */
function fileOf(row: Component): TurnFile | undefined {
  if (row.type !== "row") {
    return undefined;
  }
  const [pathPart, countsPart, button] = row.children;
  if (pathPart === undefined || countsPart === undefined) {
    return undefined;
  }
  if (pathPart.type !== "text" || countsPart.type !== "text") {
    return undefined;
  }
  const path = componentText(pathPart);
  const file: TurnFile = { path, fullPath: path, counts: componentText(countsPart) };
  if (button !== undefined && button.type === "button") {
    file.revert = { action: button.action, args: button.args };
    file.fullPath = pathInArgs(button.args, path);
  }
  return file;
}

/** The `path` the daemon put in a Revert button's arguments, or `fallback` when there is none. */
function pathInArgs(args: unknown, fallback: string): string {
  if (typeof args !== "object" || args === null || !("path" in args)) {
    return fallback;
  }
  const path = args.path;
  if (typeof path !== "string" || path === "") {
    return fallback;
  }
  return path;
}

/** The files a turn-files item lists, or undefined when the item is not one or is shaped otherwise. */
export function turnFilesOf(item: ViewItem): TurnFiles | undefined {
  if (!isTurnFilesItem(item) || item.component.type !== "stack") {
    return undefined;
  }
  const files: TurnFile[] = [];
  for (const row of item.component.children) {
    const file = fileOf(row);
    if (file === undefined) {
      return undefined;
    }
    files.push(file);
  }
  return { label: item.label ?? "", files };
}
