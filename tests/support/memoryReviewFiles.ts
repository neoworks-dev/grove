// A stand-in for the file system the viewed marks are kept in, so the store and the review service
// run under `bun test`. Files are held in a map, and every write is recorded.

import type { ReviewFiles } from "../../plugins/pull-review/store";

export class MemoryReviewFiles implements ReviewFiles {
  files = new Map<string, string>();
  writes = 0;
  /** Makes the next write fail with this sentence, once. */
  failNextWrite: string | null = null;

  async dataDirectory(): Promise<string> {
    return "/data";
  }

  async readIfExists(path: string): Promise<string | null> {
    const text = this.files.get(path);
    if (text === undefined) {
      return null;
    }
    return text;
  }

  async writeText(path: string, text: string): Promise<void> {
    if (this.failNextWrite !== null) {
      const message = this.failNextWrite;
      this.failNextWrite = null;
      throw new Error(message);
    }
    this.writes += 1;
    this.files.set(path, text);
  }
}
