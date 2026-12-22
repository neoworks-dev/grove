// What the workspace remembers between runs: the repository that was open last, and for each one
// the worktree and folder it was left on. It is one file in Grove's data directory. File access is
// behind `WorkspaceFiles` so the store runs under `bun test`.

/** What the store needs from the file system. */
export interface WorkspaceFiles {
  /** Grove's data directory (see `src/data.rs`). */
  dataDirectory(): Promise<string>;
  /** The text of a file, or null when there is none. */
  readIfExists(path: string): Promise<string | null>;
  /** Writes a file, making the folders above it. */
  writeText(path: string, text: string): Promise<void>;
}

/** Where a repository was left. */
export interface RepoPlace {
  selectedWorktreeId: string | null;
  /** The opened folder, relative to the repository's root; empty for the root itself. */
  openedFolder: string;
}

/** Everything that is remembered, with the repositories by the path of their root. */
interface Remembered {
  lastRepo: string | null;
  repos: Record<string, RepoPlace>;
}

/** The version of the file's layout. */
const FILE_VERSION = 1;

export class WorkspaceStore {
  private reading: Promise<Remembered> | null = null;
  /** The last write, which the next one waits for, so they land in the order they were made. */
  private writing: Promise<void> = Promise.resolve();

  constructor(private files: WorkspaceFiles) {}

  /** The repository that was open last, or null when there was none. */
  async lastRepo(): Promise<string | null> {
    return (await this.remembered()).lastRepo;
  }

  /** Where a repository was left, or null when it was never open. */
  async placeIn(repoPath: string): Promise<RepoPlace | null> {
    const place = (await this.remembered()).repos[repoPath];
    if (place === undefined) {
      return null;
    }
    return place;
  }

  /** Remembers where a repository is, and that it is the one open last. */
  async remember(repoPath: string, place: RepoPlace): Promise<void> {
    const remembered = await this.remembered();
    remembered.lastRepo = repoPath;
    remembered.repos[repoPath] = place;
    const text = JSON.stringify({ version: FILE_VERSION, ...remembered }, null, 2);
    const write = this.writing.then(() => this.write(text));
    this.writing = write.catch(() => {});
    await write;
  }

  /** What the file holds, read once. A reading that failed is tried again by the next caller. */
  private remembered(): Promise<Remembered> {
    if (this.reading === null) {
      this.reading = this.read().catch((error) => {
        this.reading = null;
        throw error;
      });
    }
    return this.reading;
  }

  /** Reads the file, or before there is one, what the sidecar remembered. */
  private async read(): Promise<Remembered> {
    const directory = await this.files.dataDirectory();
    const own = await this.files.readIfExists(workspacePath(directory));
    if (own !== null) {
      return parseRemembered(own, "lastRepo");
    }
    const sidecars = await this.files.readIfExists(sidecarStatePath(directory));
    if (sidecars !== null) {
      return parseRemembered(sidecars, "lastRepoPath");
    }
    return { lastRepo: null, repos: {} };
  }

  /** Writes the file. */
  private async write(text: string): Promise<void> {
    await this.files.writeText(workspacePath(await this.files.dataDirectory()), text);
  }
}

/** The file the workspace is remembered in. */
export function workspacePath(dataDirectory: string): string {
  return `${dataDirectory}/workspace/workspace.json`;
}

/** The file the sidecar remembered it in, along with much else, before native did so itself. */
export function sidecarStatePath(dataDirectory: string): string {
  return `${dataDirectory}/workbench-state.json`;
}

/**
 * What a file's text holds, with the last repository under `lastRepoField`. The sidecar's file has
 * the same fields for each repository. Whatever is not as expected is left out.
 */
function parseRemembered(raw: string, lastRepoField: string): Remembered {
  const remembered: Remembered = { lastRepo: null, repos: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return remembered;
  }
  if (!isRecord(parsed)) {
    return remembered;
  }
  const lastRepo = parsed[lastRepoField];
  if (typeof lastRepo === "string") {
    remembered.lastRepo = lastRepo;
  }
  if (!isRecord(parsed.repos)) {
    return remembered;
  }
  for (const [path, fields] of Object.entries(parsed.repos)) {
    if (isRecord(fields)) {
      remembered.repos[path] = placeFrom(fields);
    }
  }
  return remembered;
}

/** Where a repository was left, from its fields in the file. */
function placeFrom(fields: Record<string, unknown>): RepoPlace {
  const place: RepoPlace = { selectedWorktreeId: null, openedFolder: "" };
  if (typeof fields.selectedWorktreeId === "string") {
    place.selectedWorktreeId = fields.selectedWorktreeId;
  }
  if (typeof fields.openedFolder === "string") {
    place.openedFolder = fields.openedFolder;
  }
  return place;
}

/** Whether a value is an object with named fields. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
