// Where the layout is kept between runs: one file in Grove's data directory with the split tree,
// each pane's state (its zoom, the session or terminal it shows) and which pane had the focus.
// File access is behind `LayoutFiles` so the store runs under `bun test`; the real one is in
// `hostFiles.ts`.

import { findLeaf, leaves, sanitize, type LayoutNode } from "./layoutTree";

/** What the store needs from the file system. */
export interface LayoutFiles {
  /** Grove's data directory (see `src/data.rs`). */
  dataDirectory(): Promise<string>;
  /** The text of a file, or null when there is none. */
  readIfExists(path: string): Promise<string | null>;
  /** Writes a file, making the folders above it. */
  writeText(path: string, text: string): Promise<void>;
}

/** A layout as it is kept: the tree and the pane that had the focus. */
export interface SavedLayout {
  root: LayoutNode;
  focusedLeafId: string;
}

/** The version of the file's layout. */
const FILE_VERSION = 1;

/** The file the layout is kept in. */
export function layoutPath(dataDirectory: string): string {
  return `${dataDirectory}/layout/layout.json`;
}

/**
 * The layout a file's text holds, or null for a text that is not ours or holds no usable tree.
 * A focus that names no pane of the tree goes to its first pane.
 */
export function parseLayout(raw: string): SavedLayout | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) {
    return null;
  }
  const fields = parsed as Record<string, unknown>;
  const root = sanitize(fields.root);
  if (root === null) {
    return null;
  }
  let focusedLeafId = leaves(root)[0].id;
  if (typeof fields.focusedLeafId === "string" && findLeaf(root, fields.focusedLeafId) !== null) {
    focusedLeafId = fields.focusedLeafId;
  }
  return { root, focusedLeafId };
}

/** The text of the file for a layout. */
export function writeLayout(layout: SavedLayout): string {
  return JSON.stringify({ version: FILE_VERSION, root: layout.root, focusedLeafId: layout.focusedLeafId }, null, 2);
}

export class LayoutStore {
  constructor(private files: LayoutFiles) {}

  /** Reads the layout of the last run; null when none was saved or it cannot be used. */
  async load(): Promise<SavedLayout | null> {
    const path = layoutPath(await this.files.dataDirectory());
    const raw = await this.files.readIfExists(path);
    if (raw === null) {
      return null;
    }
    return parseLayout(raw);
  }

  /** Writes the layout over the one kept before. */
  async save(layout: SavedLayout): Promise<void> {
    const path = layoutPath(await this.files.dataDirectory());
    await this.files.writeText(path, writeLayout(layout));
  }
}
