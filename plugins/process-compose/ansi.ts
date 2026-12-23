// A line of terminal output as runs of styled text. Colours and weight are kept; every other
// escape sequence is dropped, and a carriage return overwrites the line as in a terminal.

/** A stretch of a line in one style. */
export interface Segment {
  text: string;
  /** A colour as `#rrggbb`, or null for the pane's own. */
  color: string | null;
  bold: boolean;
  dim: boolean;
}

interface Style {
  color: string | null;
  bold: boolean;
  dim: boolean;
}

/** A control sequence with its parameters and final letter, an OSC string, or a lone escape. */
const ESCAPE = /\u001b\[([0-9;:?]*)([ -/]*[@-~])|\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)?|\u001b./g;

/** The control characters that are left once escapes are gone, but for tabs. */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

/** The colour levels of the 256 colour cube. */
const CUBE_LEVELS = [0, 95, 135, 175, 215, 255];

/**
 * A text whose indentation and runs of spaces survive in a paragraph that wraps. The app's text
 * collapses white space unless it is told to keep it, and then does not wrap, so the spaces are
 * held apart with zero width spaces, which are not white space.
 */
export function keepSpaces(text: string): string {
  return text.replace(/^ +| {2,}/g, (spaces) => "\u200b ".repeat(spaces.length));
}

/** A line's text without any escape sequence. */
export function plainText(line: string): string {
  return segmentsOf(line, [])
    .map((segment) => segment.text)
    .join("");
}

/** A line cut into runs of one style. `palette` has the sixteen ANSI colours. */
export function segmentsOf(line: string, palette: readonly string[]): Segment[] {
  const written = lastOverwrite(line);
  const segments: Segment[] = [];
  let style: Style = { color: null, bold: false, dim: false };
  let start = 0;
  ESCAPE.lastIndex = 0;
  for (let match = ESCAPE.exec(written); match !== null; match = ESCAPE.exec(written)) {
    push(segments, written.slice(start, match.index), style);
    start = match.index + match[0].length;
    if (match[2] === "m") {
      style = applied(style, match[1], palette);
    }
  }
  push(segments, written.slice(start), style);
  return segments;
}

/** What is left of a line after its carriage returns. */
function lastOverwrite(line: string): string {
  const trimmed = line.replace(/\r+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("\r") + 1);
}

/** Adds a run of text, if anything of it can be shown. */
function push(segments: Segment[], text: string, style: Style): void {
  const shown = text.replace(CONTROL, "").replace(/\t/g, "    ");
  if (shown !== "") {
    segments.push({ text: shown, ...style });
  }
}

/** The style after a "select graphic rendition" sequence. */
function applied(current: Style, parameters: string, palette: readonly string[]): Style {
  const codes = parameters.split(/[;:]/).map(Number);
  let style = { ...current };
  for (let index = 0; index < codes.length; index += 1) {
    const code = codes[index];
    if (code === 0) {
      style = { color: null, bold: false, dim: false };
    } else if (code === 1) {
      style.bold = true;
    } else if (code === 2) {
      style.dim = true;
    } else if (code === 22) {
      style.bold = false;
      style.dim = false;
    } else if (code === 39) {
      style.color = null;
    } else if (code >= 30 && code <= 37) {
      style.color = paletteColor(palette, code - 30);
    } else if (code >= 90 && code <= 97) {
      style.color = paletteColor(palette, code - 90 + 8);
    } else if (code === 38 || code === 48) {
      const extended = extendedColor(codes.slice(index + 1), palette);
      index += extended.used;
      if (code === 38) {
        style.color = extended.color;
      }
    }
  }
  return style;
}

/** A colour of the palette, or null when it has none at that place. */
function paletteColor(palette: readonly string[], index: number): string | null {
  const color = palette[index];
  if (color === undefined) {
    return null;
  }
  return color;
}

/** The colour after code 38 or 48, and how many codes it took. */
function extendedColor(codes: readonly number[], palette: readonly string[]): { color: string | null; used: number } {
  if (codes[0] === 5) {
    return { color: indexedColor(codes[1], palette), used: 2 };
  }
  if (codes[0] === 2) {
    return { color: hex(codes[1], codes[2], codes[3]), used: 4 };
  }
  return { color: null, used: 0 };
}

/** A colour of the 256 colour table. */
function indexedColor(index: number, palette: readonly string[]): string | null {
  if (index < 16) {
    return paletteColor(palette, index);
  }
  if (index < 232) {
    const cube = index - 16;
    return hex(CUBE_LEVELS[Math.floor(cube / 36)], CUBE_LEVELS[Math.floor(cube / 6) % 6], CUBE_LEVELS[cube % 6]);
  }
  const gray = 8 + (index - 232) * 10;
  return hex(gray, gray, gray);
}

/** Three channels as `#rrggbb`. */
function hex(red: number, green: number, blue: number): string {
  const channels = [red, green, blue].map((channel) => Math.min(255, Math.max(0, channel || 0)).toString(16).padStart(2, "0"));
  return `#${channels.join("")}`;
}
