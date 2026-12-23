import { describe, expect, test } from "bun:test";
import { keepSpaces, plainText, segmentsOf } from "../plugins/process-compose/ansi";
import { candidateNames, composeChoices, composeProcesses, isProjectFile } from "../plugins/process-compose/compose";
import {
  dependenciesFromGraph,
  linesAfter,
  listEntries,
  noteFor,
  rowOf,
  selectedRow,
  statusLabel,
  type ApiProcessState,
} from "../plugins/process-compose/model";

/** A state with the given fields over an idle one. */
function state(name: string, fields: Partial<ApiProcessState> = {}): ApiProcessState {
  return {
    name,
    namespace: "default",
    status: "Pending",
    is_ready: "-",
    has_ready_probe: false,
    restarts: 0,
    exit_code: 0,
    pid: 0,
    mem: 0,
    cpu: 0,
    is_running: false,
    age: 0,
    ...fields,
  };
}

describe("a process's status", () => {
  test("a completed process with another code than zero reads as failed", () => {
    expect(statusLabel(state("a", { status: "Completed", exit_code: 3 }))).toBe("Failed");
    expect(statusLabel(state("a", { status: "Completed" }))).toBe("Completed");
    expect(statusLabel(state("a", { status: "Completed", exit_code: -1 }))).toBe("Stopped");
  });

  test("a waiting process names what it waits for", () => {
    const states = new Map([["db", state("db", { status: "Running", is_running: true, is_ready: "Not Ready" })]]);
    expect(noteFor(state("web"), [{ name: "db", condition: "healthy" }], states)).toBe("Waits for db to be healthy");
    expect(noteFor(state("web"), [{ name: "db", condition: "started" }], states)).toBe("");
  });

  test("a skipped process says which dependency failed", () => {
    const states = new Map([["build", state("build", { status: "Completed", exit_code: 3 })]]);
    const skipped = state("web", { status: "Skipped", exit_code: 1 });
    expect(noteFor(skipped, [{ name: "build", condition: "completed_successfully" }], states)).toBe("Skipped: build exited with 3");
    expect(rowOf(skipped, [], states).exitCode).toBeNull();
  });

  test("the graph's nesting gives every process its dependencies", () => {
    const found = dependenciesFromGraph({
      web: { name: "web", depends_on: { api: { name: "api", dependency_type: "healthy", depends_on: { db: { name: "db", dependency_type: "started" } } } } },
    });
    expect(found.get("web")).toEqual([{ name: "api", condition: "healthy" }]);
    expect(found.get("api")).toEqual([{ name: "db", condition: "started" }]);
  });
});

describe("the list", () => {
  const rows = [state("zeta"), state("db", { namespace: "infra" }), state("web-2"), state("web-10")].map((each) => rowOf(each, [], new Map()));

  test("is grouped by namespace, default first, numbers counted as numbers", () => {
    const names = listEntries(rows, "").map((entry) => (entry.kind === "namespace" ? `[${entry.name}]` : entry.row.name));
    expect(names).toEqual(["[default]", "web-2", "web-10", "zeta", "[infra]", "db"]);
  });

  test("is filtered by name, namespace or status", () => {
    const names = listEntries(rows, "INFRA").flatMap((entry) => (entry.kind === "process" ? [entry.row.name] : []));
    expect(names).toEqual(["db"]);
  });
});

describe("the selected process", () => {
  const rows = [state("web-1"), state("web-0"), state("db")].map((each) => rowOf(each, [], new Map()));

  test("is followed when scaling renames it", () => {
    expect(selectedRow(rows, "web")!.name).toBe("web-0");
    expect(selectedRow(rows, "db")!.name).toBe("db");
    expect(selectedRow(rows, "gone")!.name).toBe("db");
    expect(selectedRow([], "db")).toBeNull();
  });
});

describe("streamed output laid over the history", () => {
  test("leaves out what the history already had", () => {
    expect(linesAfter(["a", "b", "c"], ["b", "c", "d"])).toEqual(["d"]);
    expect(linesAfter(["a"], ["a"])).toEqual([]);
    expect(linesAfter(["a"], ["x"])).toEqual(["x"]);
    expect(linesAfter([], ["x"])).toEqual(["x"]);
  });
});

describe("compose files", () => {
  test("the preferred file comes first and a Docker file without processes is left out", () => {
    const names = ["compose.yml", "process-compose.yaml", "process-compose.dev.yaml", "process-compose.override.yaml", "README.md"];
    expect(candidateNames(names)).toEqual(["process-compose.yaml", "compose.yml", "process-compose.dev.yaml"]);
    const choices = composeChoices(names, new Map([["compose.yml", "services:\n  db: {}\n"]]));
    expect(choices.map((choice) => choice.name)).toEqual(["process-compose.yaml", "process-compose.dev.yaml"]);
    expect(choices[0].override).toBe("process-compose.override.yaml");
  });

  test("an override is laid over the file it goes with", () => {
    const processes = composeProcesses([
      "processes:\n  web:\n    command: serve\n    depends_on:\n      db:\n        condition: process_healthy\n  db:\n    command: db\n",
      "processes:\n  web:\n    disabled: true\n",
    ]);
    expect(processes[0]).toMatchObject({ name: "web", command: "serve", disabled: true, dependencies: [{ name: "db", condition: "healthy" }] });
    expect(processes[1].name).toBe("db");
  });

  test("changes to them and to .env matter", () => {
    expect(isProjectFile("process-compose.yaml")).toBe(true);
    expect(isProjectFile(".env")).toBe(true);
    expect(isProjectFile("src/process-compose.yaml")).toBe(false);
  });
});

describe("terminal output", () => {
  const palette = Array.from({ length: 16 }, (_, index) => `#0000${index.toString(16).padStart(2, "0")}`);

  test("keeps colours and drops other escapes", () => {
    expect(segmentsOf("\u001b[32mok\u001b[0m \u001b[2Kdone", palette)).toEqual([
      { text: "ok", color: palette[2], bold: false, dim: false },
      { text: " ", color: null, bold: false, dim: false },
      { text: "done", color: null, bold: false, dim: false },
    ]);
  });

  test("reads 256 and true colours", () => {
    expect(segmentsOf("\u001b[38;5;196ma\u001b[1;38;2;1;2;3mb", palette)).toEqual([
      { text: "a", color: "#ff0000", bold: false, dim: false },
      { text: "b", color: "#010203", bold: true, dim: false },
    ]);
  });

  test("indentation is held apart for a wrapping paragraph, single spaces are not", () => {
    expect(keepSpaces("  a b")).toBe("\u200b \u200b a b");
    expect(keepSpaces(" a")).toBe("\u200b a");
  });

  test("a carriage return overwrites the line", () => {
    expect(plainText("10%\r55%\r100%\r")).toBe("100%");
  });
});
