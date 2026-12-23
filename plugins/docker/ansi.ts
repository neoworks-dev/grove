// The colours of a log line. A program writes them as ANSI escape sequences; a line is split into
// runs of one style each, and every other sequence is dropped.

/** A colour of the 16 of the terminal palette by its number, or one written out as `#rrggbb`. */
export type AnsiColor = number | string;

export interface Run {
  text: string;
  color: AnsiColor | null;
  background: AnsiColor | null;
  bold: boolean;
  dim: boolean;
}

interface Style {
  color: AnsiColor | null;
  background: AnsiColor | null;
  bold: boolean;
  dim: boolean;
}

// Control sequences, operating system commands and two-character escapes.
const ESCAPE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[@-_])/g;

/** The other control characters, which have no shape to draw. */
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f]/g;

/** A line without escape sequences, for searching and copying. */
export function plainText(line: string): string {
  return line.replace(ESCAPE, "").replace(CONTROL, "");
}

/** A line as runs of one style each. */
export function ansiRuns(line: string): Run[] {
  const runs: Run[] = [];
  const style: Style = { color: null, background: null, bold: false, dim: false };
  let start = 0;
  for (const match of line.matchAll(ESCAPE)) {
    addRun(runs, line.slice(start, match.index), style);
    start = match.index + match[0].length;
    if (match[0].startsWith("\x1b[") && match[0].endsWith("m")) {
      applyStyle(style, match[0].slice(2, -1));
    }
  }
  addRun(runs, line.slice(start), style);
  return runs;
}

/**
 * A line's runs broken into rows of at most `columns` characters, at a space where one is near
 * the end. The host's preformatted text never wraps, and the log's font is monospaced, so the
 * rows are cut here.
 */
export function wrapRuns(runs: Run[], columns: number): Run[][] {
  const text = runs.map((run) => run.text).join("");
  if (columns < 1 || text.length <= columns) {
    return [runs];
  }
  const rows: Run[][] = [];
  let start = 0;
  while (start < text.length) {
    let end = start + columns;
    if (end < text.length) {
      const space = text.lastIndexOf(" ", end - 1);
      // A space too far back would leave most of the row empty.
      if (space > start + columns / 2) {
        end = space + 1;
      }
    }
    rows.push(sliceRuns(runs, start, end));
    start = end;
  }
  return rows;
}

/** The runs covering the characters from `start` up to `end`. */
function sliceRuns(runs: Run[], start: number, end: number): Run[] {
  const found: Run[] = [];
  let at = 0;
  for (const run of runs) {
    const text = run.text.slice(Math.max(0, start - at), Math.max(0, end - at));
    if (text !== "") {
      found.push({ ...run, text });
    }
    at += run.text.length;
  }
  return found;
}

/** Adds the text in the style it is written in, unless nothing is left of it. */
function addRun(runs: Run[], text: string, style: Style): void {
  const visible = text.replace(CONTROL, "").replace(/\t/g, "    ");
  if (visible !== "") {
    runs.push({ text: visible, ...style });
  }
}

/** Applies the numbers of one `ESC [ … m` sequence. */
function applyStyle(style: Style, parameters: string): void {
  const codes = parameters.split(";").map((part) => Number(part || "0"));
  for (let index = 0; index < codes.length; index += 1) {
    const code = codes[index];
    if (code === 38 || code === 48) {
      const extended = extendedColor(codes, index + 1);
      if (code === 38) {
        style.color = extended.color;
      } else {
        style.background = extended.color;
      }
      index += extended.used;
      continue;
    }
    applyCode(style, code);
  }
}

/** Applies a code that stands alone. */
function applyCode(style: Style, code: number): void {
  if (code === 0) {
    Object.assign(style, { color: null, background: null, bold: false, dim: false });
  } else if (code === 1) {
    style.bold = true;
  } else if (code === 2) {
    style.dim = true;
  } else if (code === 22) {
    style.bold = false;
    style.dim = false;
  } else if (code >= 30 && code <= 37) {
    style.color = code - 30;
  } else if (code === 39) {
    style.color = null;
  } else if (code >= 40 && code <= 47) {
    style.background = code - 40;
  } else if (code === 49) {
    style.background = null;
  } else if (code >= 90 && code <= 97) {
    style.color = code - 90 + 8;
  } else if (code >= 100 && code <= 107) {
    style.background = code - 100 + 8;
  }
}

/** The colour that follows 38 or 48: `5;n` of the 256, or `2;r;g;b`. */
function extendedColor(codes: number[], at: number): { color: AnsiColor | null; used: number } {
  if (codes[at] === 5) {
    return { color: paletteColor(codes[at + 1] || 0), used: 2 };
  }
  if (codes[at] === 2) {
    return { color: hex(codes[at + 1] || 0, codes[at + 2] || 0, codes[at + 3] || 0), used: 4 };
  }
  return { color: null, used: codes.length };
}

/** One of the 256 colours: the 16, a 6×6×6 cube and 24 greys. */
function paletteColor(number: number): AnsiColor {
  if (number < 16) {
    return number;
  }
  if (number >= 232) {
    const grey = 8 + (number - 232) * 10;
    return hex(grey, grey, grey);
  }
  const cube = number - 16;
  const step = (value: number) => {
    if (value === 0) {
      return 0;
    }
    return 55 + value * 40;
  };
  return hex(step(Math.floor(cube / 36)), step(Math.floor(cube / 6) % 6), step(cube % 6));
}

/** `#rrggbb` of three channels. */
function hex(red: number, green: number, blue: number): string {
  const channel = (value: number) => Math.min(255, value).toString(16).padStart(2, "0");
  return `#${channel(red)}${channel(green)}${channel(blue)}`;
}
