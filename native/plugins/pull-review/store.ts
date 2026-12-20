// Where the files marked as viewed are kept between runs: one file in Grove's data directory, with
// the marks of every review by the worktree's path and the review's key. File access is behind
// `ReviewFiles` so the store runs under `bun test`; the real one is in `hostFiles.ts`.

import type { ViewedMarks } from "./model";

/** What the store needs from the file system. */
export interface ReviewFiles {
  /** Grove's data directory (see `src/data.rs`). */
  dataDirectory(): Promise<string>;
  /** The text of a file, or null when there is none. */
  readIfExists(path: string): Promise<string | null>;
  /** Writes a file, making the folders above it. */
  writeText(path: string, text: string): Promise<void>;
}

/** The marks of every review, by `reviewId`. */
type AllMarks = Record<string, ViewedMarks>;

/** The version of the file's layout. */
const FILE_VERSION = 1;

/** The file the marks are kept in. */
export function viewedPath(dataDirectory: string): string {
  return `${dataDirectory}/review/viewed.json`;
}

/** Names a review in the file: the worktree it is of, and which review of it, such as `pull:12`. */
export function reviewId(worktreePath: string, key: string): string {
  return `${worktreePath}#${key}`;
}

/** The marks a file's text holds. A text that is not ours gives none, and an entry that is damaged is left out. */
export function parseMarks(raw: string): AllMarks {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null) {
    return {};
  }
  const reviews = (parsed as Record<string, unknown>).reviews;
  if (typeof reviews !== "object" || reviews === null) {
    return {};
  }
  const all: AllMarks = {};
  for (const [id, marks] of Object.entries(reviews)) {
    const kept = keptMarks(marks);
    if (Object.keys(kept).length > 0) {
      all[id] = kept;
    }
  }
  return all;
}

/** The marks of one review's entry that are a path with a blob. */
function keptMarks(value: unknown): ViewedMarks {
  const kept: ViewedMarks = {};
  if (typeof value !== "object" || value === null) {
    return kept;
  }
  for (const [path, blob] of Object.entries(value)) {
    if (typeof blob === "string" && blob !== "") {
      kept[path] = blob;
    }
  }
  return kept;
}

/** The text of the file for these marks. */
export function writeMarks(all: AllMarks): string {
  return JSON.stringify({ version: FILE_VERSION, reviews: all }, null, 2);
}

export class ViewedStore {
  private loaded: Promise<AllMarks> | null = null;
  /** Writes wait for the one before, so the file always ends as the newest state. */
  private writing: Promise<void> = Promise.resolve();

  constructor(private files: ReviewFiles) {}

  /** The marks of a review, empty when it has none. */
  async marksOf(id: string): Promise<ViewedMarks> {
    const all = await this.all();
    const marks = all[id];
    if (marks === undefined) {
      return {};
    }
    return { ...marks };
  }

  /** Keeps a review's marks, replacing what it had; no marks forgets the review. Resolves when the file is written. */
  async save(id: string, marks: ViewedMarks): Promise<void> {
    const all = await this.all();
    if (Object.keys(marks).length === 0) {
      delete all[id];
    } else {
      all[id] = { ...marks };
    }
    const text = writeMarks(all);
    // A write that failed is told to its own caller, and does not stop the ones after it.
    const written = this.writing.catch(() => {}).then(() => this.write(text));
    this.writing = written;
    return written;
  }

  /** The marks of every review, read from the file the first time. */
  private all(): Promise<AllMarks> {
    if (this.loaded === null) {
      this.loaded = this.read();
    }
    return this.loaded;
  }

  /** Reads the file; one that is missing or cannot be read has no marks. */
  private async read(): Promise<AllMarks> {
    try {
      const raw = await this.files.readIfExists(viewedPath(await this.files.dataDirectory()));
      if (raw === null) {
        return {};
      }
      return parseMarks(raw);
    } catch {
      return {};
    }
  }

  /** Writes the file. */
  private async write(text: string): Promise<void> {
    await this.files.writeText(viewedPath(await this.files.dataDirectory()), text);
  }
}
