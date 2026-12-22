// What setting up worktrees remembers for each repository: the commands the user allowed, whether
// the ones for the first worktree ran, and which block of ports each worktree has. It is one file
// in Grove's data directory.

import { electronStatePath, type WorkspaceFiles } from "../workspace/store";
import type { SetupCommands } from "./config";

/** What is remembered for one repository. */
export interface SetupRecord {
  /** The commands the user allowed, word for word; null when none were. */
  trusted: SetupCommands | null;
  /** Whether the commands for the first worktree ran. */
  onceDone: boolean;
  /** Each worktree's block of ports, by its path. The blocks are counted from 0. */
  portSlots: Record<string, number>;
}

/** The version of the file's layout. */
const FILE_VERSION = 1;

export class SetupStore {
  private reading: Promise<Record<string, SetupRecord>> | null = null;
  /** The last write, which the next one waits for, so they land in the order they were made. */
  private writing: Promise<void> = Promise.resolve();

  constructor(private files: WorkspaceFiles) {}

  /** What is remembered for a repository. */
  async recordFor(repoPath: string): Promise<SetupRecord> {
    const record = (await this.remembered())[repoPath];
    if (record === undefined) {
      return { trusted: null, onceDone: false, portSlots: {} };
    }
    return record;
  }

  /** Changes some of what is remembered for a repository. */
  async update(repoPath: string, changes: Partial<SetupRecord>): Promise<void> {
    const repos = await this.remembered();
    repos[repoPath] = { ...(await this.recordFor(repoPath)), ...changes };
    const text = JSON.stringify({ version: FILE_VERSION, repos }, null, 2);
    const write = this.writing.then(() => this.write(text));
    this.writing = write.catch(() => {});
    await write;
  }

  /** What the file holds, read once. A reading that failed is tried again by the next caller. */
  private remembered(): Promise<Record<string, SetupRecord>> {
    if (this.reading === null) {
      this.reading = this.read().catch((error) => {
        this.reading = null;
        throw error;
      });
    }
    return this.reading;
  }

  /** Reads the file, or before there is one, what the Electron app remembered. */
  private async read(): Promise<Record<string, SetupRecord>> {
    const directory = await this.files.dataDirectory();
    const own = await this.files.readIfExists(setupPath(directory));
    if (own !== null) {
      return parseRecords(own);
    }
    const earlier = await this.files.readIfExists(electronStatePath(directory));
    if (earlier !== null) {
      return parseRecords(earlier);
    }
    return {};
  }

  /** Writes the file. */
  private async write(text: string): Promise<void> {
    await this.files.writeText(setupPath(await this.files.dataDirectory()), text);
  }
}

/** The file setups are remembered in. */
export function setupPath(dataDirectory: string): string {
  return `${dataDirectory}/worktrees/setup.json`;
}

/**
 * The records in a file's text, Grove's own or the Electron app's, which keeps the ports and whether the
 * first setup ran under names of its own. Whatever is not as expected is left out: the user is then
 * asked again, which is the safe way to be wrong.
 */
function parseRecords(raw: string): Record<string, SetupRecord> {
  const records: Record<string, SetupRecord> = {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return records;
  }
  if (!isRecord(parsed) || !isRecord(parsed.repos)) {
    return records;
  }
  for (const [path, fields] of Object.entries(parsed.repos)) {
    if (isRecord(fields)) {
      records[path] = {
        trusted: commandsFrom(fields.trusted),
        onceDone: fields.onceDone === true || fields.setupOnceDone === true,
        portSlots: slotsFrom(fields.portSlots),
      };
    }
  }
  return records;
}

/** The commands a field holds, or null when it holds anything else. */
function commandsFrom(value: unknown): SetupCommands | null {
  if (!isRecord(value) || !isTextList(value.once) || !isTextList(value.perWorktree)) {
    return null;
  }
  return { once: value.once, perWorktree: value.perWorktree };
}

/** The blocks of ports a field holds. */
function slotsFrom(value: unknown): Record<string, number> {
  const slots: Record<string, number> = {};
  if (!isRecord(value)) {
    return slots;
  }
  for (const [path, slot] of Object.entries(value)) {
    if (typeof slot === "number" && Number.isInteger(slot) && slot >= 0) {
      slots[path] = slot;
    }
  }
  return slots;
}

/** Whether a value is a list of texts. */
function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** Whether a value is an object with named fields. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
