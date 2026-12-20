// Where what a review remembers is kept between runs: one file in Grove's data directory. It holds
// the files marked as viewed, by the worktree's path and the review's key, and the commit each
// pull request was last reviewed at, by the repository's path and the review's key. File access is
// behind `ReviewFiles` so the store runs under `bun test`; the real one is in `hostFiles.ts`.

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

/** Everything the file holds. */
export interface StoredReviews {
  /** The marks of every review, by `reviewId`. */
  marks: Record<string, ViewedMarks>;
  /** The commit each review was last finished at, by `headId`. */
  heads: Record<string, string>;
}

/** The version of the file's layout. */
const FILE_VERSION = 1;

/** The file the marks are kept in. */
export function viewedPath(dataDirectory: string): string {
  return `${dataDirectory}/review/viewed.json`;
}

/** Names a review's marks in the file: the worktree it is of, and which review of it, such as `pull:12`. */
export function reviewId(worktreePath: string, key: string): string {
  return `${worktreePath}#${key}`;
}

/** Names a review's last reviewed commit: the repository it is in, and which review of it. A pull request keeps it whichever worktree it is read in. */
export function headId(repositoryPath: string, key: string): string {
  return `${repositoryPath}#${key}`;
}

/** What a file's text holds. A text that is not ours gives nothing, and an entry that is damaged is left out. */
export function parseStored(raw: string): StoredReviews {
  const stored: StoredReviews = { marks: {}, heads: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return stored;
  }
  if (typeof parsed !== "object" || parsed === null) {
    return stored;
  }
  const fields = parsed as Record<string, unknown>;
  stored.marks = keptReviews(fields.reviews);
  stored.heads = keptHeads(fields.reviewedHeads);
  return stored;
}

/** The reviews of a file's `reviews` entry that have at least one mark. */
function keptReviews(value: unknown): Record<string, ViewedMarks> {
  const kept: Record<string, ViewedMarks> = {};
  if (typeof value !== "object" || value === null) {
    return kept;
  }
  for (const [id, marks] of Object.entries(value)) {
    const entry = keptMarks(marks);
    if (Object.keys(entry).length > 0) {
      kept[id] = entry;
    }
  }
  return kept;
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

/** The entries of a file's `reviewedHeads` that are a name with a commit. */
function keptHeads(value: unknown): Record<string, string> {
  const kept: Record<string, string> = {};
  if (typeof value !== "object" || value === null) {
    return kept;
  }
  for (const [id, commit] of Object.entries(value)) {
    if (typeof commit === "string" && commit !== "") {
      kept[id] = commit;
    }
  }
  return kept;
}

/** The text of the file for this state. */
export function writeStored(stored: StoredReviews): string {
  return JSON.stringify({ version: FILE_VERSION, reviews: stored.marks, reviewedHeads: stored.heads }, null, 2);
}

export class ViewedStore {
  private loaded: Promise<StoredReviews> | null = null;
  /** Writes wait for the one before, so the file always ends as the newest state. */
  private writing: Promise<void> = Promise.resolve();

  constructor(private files: ReviewFiles) {}

  /** The marks of a review, empty when it has none. */
  async marksOf(id: string): Promise<ViewedMarks> {
    const stored = await this.all();
    const marks = stored.marks[id];
    if (marks === undefined) {
      return {};
    }
    return { ...marks };
  }

  /** Keeps a review's marks, replacing what it had; no marks forgets the review. Resolves when the file is written. */
  async save(id: string, marks: ViewedMarks): Promise<void> {
    const stored = await this.all();
    if (Object.keys(marks).length === 0) {
      delete stored.marks[id];
    } else {
      stored.marks[id] = { ...marks };
    }
    return this.write(stored);
  }

  /** The commit a review was last finished at, or null when it never was. */
  async lastReviewed(id: string): Promise<string | null> {
    const stored = await this.all();
    const commit = stored.heads[id];
    if (commit === undefined) {
      return null;
    }
    return commit;
  }

  /** Keeps the commit a review was finished at. Resolves when the file is written. */
  async saveLastReviewed(id: string, commit: string): Promise<void> {
    const stored = await this.all();
    stored.heads[id] = commit;
    return this.write(stored);
  }

  /** Writes the state to the file, after the writes before it. A write that failed is told to its own caller, and does not stop the ones after it. */
  private write(stored: StoredReviews): Promise<void> {
    const text = writeStored(stored);
    const written = this.writing.catch(() => {}).then(() => this.writeText(text));
    this.writing = written;
    return written;
  }

  /** Everything in the file, read the first time. */
  private all(): Promise<StoredReviews> {
    if (this.loaded === null) {
      this.loaded = this.read();
    }
    return this.loaded;
  }

  /** Reads the file; one that is missing or cannot be read has nothing. */
  private async read(): Promise<StoredReviews> {
    try {
      const raw = await this.files.readIfExists(viewedPath(await this.files.dataDirectory()));
      if (raw === null) {
        return { marks: {}, heads: {} };
      }
      return parseStored(raw);
    } catch {
      return { marks: {}, heads: {} };
    }
  }

  /** Writes the file. */
  private async writeText(text: string): Promise<void> {
    await this.files.writeText(viewedPath(await this.files.dataDirectory()), text);
  }
}
