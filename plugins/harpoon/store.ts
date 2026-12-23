// The marks of every worktree, kept between runs in one file in Grove's data directory. File
// access is behind `HarpoonFiles` so the store runs under `bun test`.

import type { Mark } from "./model";

/** What the store needs from the file system. */
export interface HarpoonFiles {
  /** Grove's data directory (see `src/data.rs`). */
  dataDirectory(): Promise<string>;
  /** The text of a file, or null when there is none. */
  readIfExists(path: string): Promise<string | null>;
  /** Writes a file, making the folders above it. */
  writeText(path: string, text: string): Promise<void>;
}

/** The marks of each worktree, by its path. */
export type MarkLists = Record<string, Mark[]>;

/** The version of the file's layout. */
const FILE_VERSION = 1;

export class HarpoonStore {
  /** The last write, which the next one waits for, so they land in the order they were made. */
  private writing: Promise<void> = Promise.resolve();

  constructor(private files: HarpoonFiles) {}

  /** The kept marks; none before anything was marked, or when the file is not what was written. */
  async load(): Promise<MarkLists> {
    const text = await this.files.readIfExists(marksPath(await this.files.dataDirectory()));
    if (text === null) {
      return {};
    }
    return parseLists(text);
  }

  /** Writes the marks as they are now. */
  save(lists: MarkLists): Promise<void> {
    const text = JSON.stringify({ version: FILE_VERSION, worktrees: lists }, null, 2);
    const write = this.writing.then(async () => this.files.writeText(marksPath(await this.files.dataDirectory()), text));
    this.writing = write.catch(() => {});
    return write;
  }
}

/** The file the marks are kept in. */
export function marksPath(dataDirectory: string): string {
  return `${dataDirectory}/harpoon/marks.json`;
}

/** The marks a file's text holds, leaving out whatever is not as expected. */
function parseLists(text: string): MarkLists {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {};
  }
  if (!isRecord(parsed) || !isRecord(parsed.worktrees)) {
    return {};
  }
  const lists: MarkLists = {};
  for (const [worktreePath, marks] of Object.entries(parsed.worktrees)) {
    if (Array.isArray(marks)) {
      lists[worktreePath] = marks.filter(isMark);
    }
  }
  return lists;
}

/** Whether a value has the fields of a mark. */
function isMark(value: unknown): value is Mark {
  return isRecord(value) && typeof value.path === "string" && typeof value.line === "number" && typeof value.column === "number";
}

/** Whether a value is an object with named fields. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
