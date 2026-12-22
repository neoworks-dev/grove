// Shell commands laid out as the terminal app lays them out (neoworks-harness
// renderers/ratatui/src/shell.rs): a line too long is broken after its `&&`, `||`, `;` (and `|`
// when a pipeline alone is too long), only where bash takes a newline the same way. Ported from
// neo-gui (neoworks-harness apps/gui, lib/shell.ts). Plain functions, so they are tested without a
// window.

/**
 * `source` with every line longer than `width` broken after its `&&`, `||` and `;`, the parts
 * after the first indented two more; after `|` too when that is not enough. Not inside quotes,
 * parentheses or `$(…)`, comments or heredoc bodies. Lines that fit stay as they are.
 */
export function reflowCommand(source: string, width: number): string {
  const lists = new CommandScanner(source, width, false).reflow();
  if (lists.split("\n").every((line) => line.length <= width)) {
    return lists;
  }
  return new CommandScanner(source, width, true).reflow();
}

/** A heredoc opened on the current line: its terminator, and whether leading tabs are stripped from its body. */
interface Heredoc {
  terminator: string;
  stripTabs: boolean;
}

/** Characters that end a heredoc's terminator word. */
const WORD_END = ";|&<>()";

/** Walks a command one character at a time, noting where each line may break. */
class CommandScanner {
  private readonly chars: string[];
  private output = "";
  /** The current line, and where it may break (indices into it). */
  private line: string[] = [];
  private breaks: number[] = [];
  private quote: string | undefined;
  private depth = 0;
  private heredocs: Heredoc[] = [];
  /** Whether the next character starts a word, where `#` starts a comment. */
  private wordStart = true;
  private index = 0;

  constructor(
    source: string,
    private readonly width: number,
    /** Whether a pipe is a place to break too. */
    private readonly pipes: boolean,
  ) {
    this.chars = Array.from(source);
  }

  /** The source with its long lines broken. */
  reflow(): string {
    while (this.index < this.chars.length) {
      this.step();
    }
    return this.output + flushLine(this.line, this.breaks, this.width);
  }

  /** The character at `index`; empty past the end. */
  private at(index: number): string {
    const char = this.chars[index];
    if (char === undefined) {
      return "";
    }
    return char;
  }

  /** Takes the next character onto the current line. */
  private take(): string {
    const char = this.at(this.index);
    this.line.push(char);
    this.index += 1;
    return char;
  }

  /** Reads one character, and whatever it starts that has to be read whole. */
  private step(): void {
    if (this.at(this.index) === "\n") {
      this.endLine();
      return;
    }
    const char = this.take();
    if (this.quote !== undefined) {
      this.inQuote(char);
      return;
    }
    this.outsideQuote(char);
  }

  /** Ends the current line, and copies the bodies of the heredocs it opened as they are. */
  private endLine(): void {
    this.output += `${flushLine(this.line, this.breaks, this.width)}\n`;
    this.line = [];
    this.breaks = [];
    this.wordStart = true;
    this.index += 1;
    for (const heredoc of this.heredocs) {
      this.copyHeredoc(heredoc);
    }
    this.heredocs = [];
  }

  /** Copies a heredoc's body up to and with its terminator line. */
  private copyHeredoc(heredoc: Heredoc): void {
    while (this.index < this.chars.length) {
      let end = this.chars.indexOf("\n", this.index);
      if (end < 0) {
        end = this.chars.length;
      }
      const body = this.chars.slice(this.index, end).join("");
      this.output += body;
      this.index = end;
      if (this.index < this.chars.length) {
        this.output += "\n";
        this.index += 1;
      }
      let compared = body;
      if (heredoc.stripTabs) {
        compared = body.replace(/^\t+/, "");
      }
      if (compared === heredoc.terminator) {
        return;
      }
    }
  }

  /** A character inside quotes: only the closing quote, and in double quotes an escape, matter. */
  private inQuote(char: string): void {
    if (this.quote === "'") {
      if (char === "'") {
        this.quote = undefined;
      }
      return;
    }
    if (char === "\\" && this.index < this.chars.length && this.at(this.index) !== "\n") {
      this.take();
      return;
    }
    if (char === this.quote) {
      this.quote = undefined;
    }
  }

  /** A character outside quotes. */
  private outsideQuote(char: string): void {
    switch (char) {
      case "\\":
        if (this.index < this.chars.length && this.at(this.index) !== "\n") {
          this.take();
        }
        this.wordStart = false;
        return;
      case "'":
      case '"':
      case "`":
        this.quote = char;
        this.wordStart = false;
        return;
      case "#":
        this.comment();
        return;
      case "(":
        this.depth += 1;
        this.wordStart = true;
        return;
      case ")":
        this.depth -= 1;
        this.wordStart = true;
        return;
      case "<":
        this.redirectIn();
        this.wordStart = false;
        return;
      case "|":
      case "&":
      case ";":
        this.operator(char);
        this.wordStart = true;
        return;
      default:
        this.wordStart = /\s/.test(char);
    }
  }

  /** A `#` that starts a word starts a comment, which runs to the end of the line. */
  private comment(): void {
    if (!this.wordStart) {
      return;
    }
    while (this.index < this.chars.length && this.at(this.index) !== "\n") {
      this.take();
    }
  }

  /** After a `<`: a here-string `<<<` passes, a heredoc `<<` notes its terminator. */
  private redirectIn(): void {
    if (this.at(this.index) === "<" && this.at(this.index + 1) === "<") {
      this.take();
      this.take();
      return;
    }
    if (this.at(this.index) !== "<") {
      return;
    }
    this.take();
    const stripTabs = this.at(this.index) === "-";
    if (stripTabs) {
      this.take();
    }
    while (this.at(this.index) === " " || this.at(this.index) === "\t") {
      this.take();
    }
    const terminator = this.heredocTerminator();
    // `1 << 2` shifts; a terminator is a word.
    if (/^[\p{L}_]/u.test(terminator)) {
      this.heredocs.push({ terminator, stripTabs });
    }
  }

  /** Reads a heredoc's terminator word, without its quotes. */
  private heredocTerminator(): string {
    let terminator = "";
    while (this.index < this.chars.length) {
      const next = this.at(this.index);
      if (/\s/.test(next) || WORD_END.includes(next)) {
        break;
      }
      this.take();
      if (next !== "'" && next !== '"' && next !== "\\") {
        terminator += next;
      }
    }
    return terminator;
  }

  /** A run of `|`, `&` and `;`: a list operator (and a pipe, when pipes break) is a place to break. */
  private operator(first: string): void {
    let operator = first;
    while (this.index < this.chars.length && "|&;".includes(this.at(this.index))) {
      operator += this.take();
    }
    // `>&` and `&>` redirect, and a lone `&` backgrounds: no break after those.
    const redirect = operator.startsWith("&") && this.at(this.index) === ">";
    const list = operator === "&&" || operator === "||" || operator === ";" || operator === ";;";
    const pipe = this.pipes && (operator === "|" || operator === "|&");
    if (this.depth === 0 && !redirect && (list || pipe)) {
      this.breaks.push(this.line.length);
    }
  }
}

/** One line: as it is when it fits, else broken at `breaks`, the parts after the first indented two more. */
function flushLine(chars: readonly string[], breaks: readonly number[], width: number): string {
  const line = chars.join("");
  if (breaks.length === 0 || chars.length <= width) {
    return line;
  }
  const indentMatch = /^[ \t]*/.exec(line);
  let indent = "";
  if (indentMatch !== null) {
    indent = indentMatch[0];
  }
  let flowed = "";
  let from = 0;
  let first = true;
  for (const end of [...breaks, chars.length]) {
    const raw = chars.slice(from, end).join("");
    from = end;
    let part = raw.trim();
    if (first) {
      part = raw.trimEnd();
    }
    if (part === "") {
      continue;
    }
    if (!first) {
      flowed += `\n${indent}  `;
    }
    flowed += part;
    first = false;
  }
  return flowed;
}
