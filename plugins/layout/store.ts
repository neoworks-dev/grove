// Where the layout is kept between runs: a file per opened folder in Grove's data directory with
// the split tree, each pane's state (its zoom, the session or terminal it shows) and which pane
// had the focus, and one more for while no folder is open.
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

/**
 * A layout as it is kept: the tree, the pane that had the focus, and what the parts of the window
 * outside the tree keep by name, such as whether the bottom panel is open.
 */
export interface SavedLayout {
  root: LayoutNode;
  focusedLeafId: string;
  extras?: Record<string, unknown>;
}

/** The version of the file's layout. */
const FILE_VERSION = 1;

/**
 * The file a layout is kept in: the project's own, or with no project the one shown before a
 * folder is open, which is also the single layout kept before layouts were per project.
 */
export function layoutPath(dataDirectory: string, project: string | null = null): string {
  if (project === null) {
    return `${dataDirectory}/layout/layout.json`;
  }
  return `${dataDirectory}/layout/projects/${encodeURIComponent(project)}.json`;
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
  let extras: Record<string, unknown> = {};
  if (typeof fields.extras === "object" && fields.extras !== null && !Array.isArray(fields.extras)) {
    extras = fields.extras as Record<string, unknown>;
  }
  return { root, focusedLeafId, extras };
}

/** The text of the file for a layout. */
export function writeLayout(layout: SavedLayout): string {
  let extras: Record<string, unknown> = {};
  if (layout.extras !== undefined) {
    extras = layout.extras;
  }
  return JSON.stringify({ version: FILE_VERSION, root: layout.root, focusedLeafId: layout.focusedLeafId, extras }, null, 2);
}

export class LayoutStore {
  constructor(private files: LayoutFiles) {}

  /** Reads the layout last kept for a project, or for no project; null when none was saved or it cannot be used. */
  async load(project: string | null = null): Promise<SavedLayout | null> {
    const path = layoutPath(await this.files.dataDirectory(), project);
    const raw = await this.files.readIfExists(path);
    if (raw === null) {
      return null;
    }
    return parseLayout(raw);
  }

  /** Writes a project's layout, or the one for no project, over the one kept before. */
  async save(layout: SavedLayout, project: string | null = null): Promise<void> {
    const path = layoutPath(await this.files.dataDirectory(), project);
    await this.files.writeText(path, writeLayout(layout));
  }
}
