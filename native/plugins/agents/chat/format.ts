// How the chat writes durations, times and counts. Ported from neo-gui (neoworks-harness
// apps/gui, transcript/format.ts). Plain functions, so they are tested without a window.

/** A duration as the "Worked for" row writes it: `12s`, `3m 43s`, `1h 5m`. */
export function duration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ${seconds % 60}s`;
  }
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** A number with two digits, `07`. */
function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

/** The time of day of a Unix time in milliseconds, as `14:05`, in the local zone. */
export function clockTime(timestamp: number): string {
  const date = new Date(timestamp);
  return `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
}

/** The last `cap` lines of `text`, and how many came before them: the end of an output is what matters. */
export function tailLines(text: string, cap: number): { text: string; hidden: number } {
  const lines = text.split("\n");
  if (lines.length <= cap + 1) {
    return { text, hidden: 0 };
  }
  return { text: lines.slice(-cap).join("\n"), hidden: lines.length - cap };
}

/** `1 file`, `3 files`. */
export function count(amount: number, one: string, many = `${one}s`): string {
  if (amount === 1) {
    return `${amount} ${one}`;
  }
  return `${amount} ${many}`;
}
