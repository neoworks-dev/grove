import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { vimNextKeys } from "../plugins/which-key/vimKeys";

// Which-key's vim table is kept by hand beside a parser written in Rust, and the two drifted once:
// `gd`, `gr` and `gI` were added to the parser and never to the table. These tests read the parser
// at the revision this app pins (it is installed in node_modules) and fail when a key it takes after
// a prefix is missing from the table, or the table lists one it does not take.

const PARSER_PATH = join(
  import.meta.dir,
  "..",
  "node_modules",
  "@neoworks",
  "svelte-gpui",
  "packages",
  "svelte-gpui-editor",
  "editor-core",
  "src",
  "vim",
  "parse.rs",
);
const parserSource = readFileSync(PARSER_PATH, "utf8");

/** The text of a Rust function, from its `fn` line to the closing brace at the start of a line. */
function functionBody(name: string): string {
  const start = parserSource.indexOf(`fn ${name}(`);
  if (start < 0) {
    throw new Error(`the parser has no function ${name} any more; update this test with it`);
  }
  const end = parserSource.indexOf("\n}\n", start);
  return parserSource.slice(start, end);
}

/** The one-character keys a function's match arms name, written as `"x" | "y" =>`. */
function stringArmKeys(body: string): string[] {
  const keys: string[] = [];
  for (const line of body.split("\n")) {
    const arrow = line.indexOf("=>");
    if (arrow < 0) {
      continue;
    }
    for (const found of line.slice(0, arrow).matchAll(/"((?:\\"|[^"])*)"/g)) {
      const key = found[1].replace(/\\"/g, '"');
      if (key.length === 1) {
        keys.push(key);
      }
    }
  }
  return keys;
}

/** The characters `object_for` names, written as `'w' | '\'' =>`. */
function objectKeys(): string[] {
  const keys: string[] = [];
  for (const line of functionBody("object_for").split("\n")) {
    const arrow = line.indexOf("=>");
    if (arrow < 0) {
      continue;
    }
    for (const found of line.slice(0, arrow).matchAll(/'(\\'|[^'])'/g)) {
      keys.push(found[1].replace(/\\'/g, "'"));
    }
  }
  return keys;
}

/** The keys the table lists after a pending command, each row's key split into its separate keys. */
function tableKeys(pending: string, mode = "NORMAL"): string[] {
  const keys: string[] = [];
  for (const next of vimNextKeys(pending, mode)) {
    keys.push(...next.key.split(" "));
  }
  return keys.sort();
}

describe("which-key's vim table against the parser", () => {
  test("g lists every motion, command, operator and language key the parser takes after it", () => {
    const operatorBody = functionBody("operator_for");
    const operators = stringArmKeys(operatorBody.slice(operatorBody.indexOf('"g" =>')));
    const fromParser = [
      ...stringArmKeys(functionBody("parse_g_motion")),
      ...stringArmKeys(functionBody("parse_g_simple")),
      ...operators.filter((key) => key !== "g"),
    ].sort();
    expect(tableKeys("g")).toEqual(fromParser);
    expect(tableKeys("g", "VISUAL")).toEqual(fromParser);
  });

  test("gd, gr and gI are listed for what the language server answers", () => {
    const rows = vimNextKeys("g", "NORMAL");
    expect(rows.find((row) => row.key === "d")?.description).toBe("Go to definition");
    expect(rows.find((row) => row.key === "r")?.description).toBe("References");
    expect(rows.find((row) => row.key === "I")?.description).toBe("Go to implementation");
  });

  test("z, Z and the bracket keys list what the parser takes", () => {
    expect(tableKeys("z")).toEqual(stringArmKeys(functionBody("parse_scroll")).sort());
    expect(tableKeys("Z")).toEqual(stringArmKeys(functionBody("parse_save_and_close")).sort());
    const gotoChange = functionBody("parse_goto_change");
    const changeKey = /next != "(.)"/.exec(gotoChange)?.[1];
    expect(tableKeys("]")).toEqual([changeKey]);
    expect(tableKeys("[")).toEqual([changeKey]);
  });

  test("inside and around list every text object the parser names", () => {
    expect(tableKeys("di")).toEqual(objectKeys().sort());
    expect(tableKeys("i", "VISUAL")).toEqual(objectKeys().sort());
  });

  test("an operator lists every motion the parser reads, but not marks, which it refuses", () => {
    const motions = stringArmKeys(functionBody("parse_motion")).filter((key) => key !== "'" && key !== "`");
    const listed = tableKeys("d").filter((key) => key !== "d");
    expect(listed).toEqual([...motions, "i", "a"].sort());
  });

  test("a g operator doubles on its own key, as gugu does", () => {
    expect(tableKeys("gug")).toContain("u");
    expect(tableKeys("dg")).not.toContain("d");
  });

  test("the keys that wait for a character list one", () => {
    for (const pending of ["f", "F", "t", "T", "m", "'", "`", "r"]) {
      expect(vimNextKeys(pending, "NORMAL").length).toBeGreaterThan(0);
      expect(vimNextKeys(pending, "VISUAL").length).toBeGreaterThan(0);
    }
    expect(tableKeys("df")).toEqual(tableKeys("f"));
  });
});
