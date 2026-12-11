// The files a turn changed, as the daemon lists them when the turn ends: an item `f<seq>` whose
// component is a stack of rows, each the file's path, its line counts and a Revert button
// (neoworks-harness daemon/src/view/session-view.ts, turnFiles). The chat draws it as a card of
// its own; anything shaped otherwise is drawn as it is. Plain functions, so they are tested
// without a window.

import type { Component, ViewItem } from "@suite/protocol/types";
import { componentText } from "./components";

/** One file of the list. */
export interface TurnFile {
  /** As the daemon shortened it. */
  path: string;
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
  const file: TurnFile = { path: componentText(pathPart), counts: componentText(countsPart) };
  if (button !== undefined && button.type === "button") {
    file.revert = { action: button.action, args: button.args };
  }
  return file;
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
