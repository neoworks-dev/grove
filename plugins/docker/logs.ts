// The lines of the log being followed: a bounded buffer with a search over it.

import { plainText } from "./ansi";

/** How many lines are kept; older ones fall off. */
export const MAX_LOG_LINES = 5000;

export interface LogLine {
  /** Counts up, so a row keeps its place when old lines fall off. */
  number: number;
  source: "out" | "error";
  text: string;
}

export class LogBuffer {
  private lines: LogLine[] = [];
  private count = 0;

  /** Adds lines, dropping the oldest beyond the limit. */
  add(lines: ["out" | "error", string][]): void {
    for (const [source, text] of lines) {
      this.count += 1;
      this.lines.push({ number: this.count, source, text });
    }
    if (this.lines.length > MAX_LOG_LINES) {
      this.lines.splice(0, this.lines.length - MAX_LOG_LINES);
    }
  }

  /** The lines kept, in a new array so a list sees the change. */
  all(): LogLine[] {
    return this.lines.slice();
  }

  clear(): void {
    this.lines = [];
  }

  /** The kept lines as text without colours, for copying. */
  text(): string {
    return this.lines.map((line) => plainText(line.text)).join("\n");
  }

  /** The positions of the lines that hold the query, ignoring case. */
  matches(query: string): number[] {
    const wanted = query.toLowerCase();
    if (wanted === "") {
      return [];
    }
    const found: number[] = [];
    this.lines.forEach((line, index) => {
      if (plainText(line.text).toLowerCase().includes(wanted)) {
        found.push(index);
      }
    });
    return found;
  }
}
