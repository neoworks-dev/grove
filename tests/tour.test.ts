import { describe, expect, test } from "bun:test";
import { Context as RootContext, type Context } from "@neoworks/extension-system";
import { EditorService, type Decoration, type DocumentEvent, type DocumentHost, type DocumentSummary } from "../plugins/editor/service";
import { LayoutService } from "../plugins/layout/service";
import {
  EXPLANATION_LINES,
  TOUR_SOURCE,
  describeStop,
  explanationLines,
  parseTour,
  stopHeading,
  stopPlace,
  stopRows,
  type Tour,
} from "../plugins/tour/model";
import { TourService } from "../plugins/tour/service";
import { tourTools } from "../plugins/tour/tools";

const WORKTREE = "/work/repo";

/** The tour an agent would send for two files. */
function sampleTour(): Tour {
  return {
    title: "Greeting",
    stops: [
      { path: "src/util.ts", line: 2, endLine: 4, title: "The helper", explanation: "greet now takes the punctuation." },
      { path: "src/index.ts", line: 5, endLine: 5, title: "", explanation: "The caller passes a question mark." },
      { path: "/elsewhere/notes.md", line: 1, endLine: 1, title: "Notes", explanation: "Absolute paths are left alone." },
    ],
  };
}

describe("what an agent sends", () => {
  test("a tour is its title and its stops, with the last line of a stop defaulting to its first", () => {
    const tour = parseTour({
      title: " Greeting ",
      stops: [
        { path: "a.ts", line: 3, explanation: " Why. " },
        { path: "b.ts", line: 2, endLine: 9, title: "B", explanation: "Because." },
      ],
    });
    expect(tour).toEqual({
      title: "Greeting",
      stops: [
        { path: "a.ts", line: 3, endLine: 3, title: "", explanation: "Why." },
        { path: "b.ts", line: 2, endLine: 9, title: "B", explanation: "Because." },
      ],
    });
  });

  test("a mistake comes back as a sentence that names the stop", () => {
    const stop = { path: "a.ts", line: 3, explanation: "x" };
    expect(parseTour({})).toContain("needs a list of stops");
    expect(parseTour({ stops: [] })).toContain("needs a list of stops");
    expect(parseTour({ stops: [stop, { ...stop, path: "" }] })).toBe("stop 2 needs a path");
    expect(parseTour({ stops: [{ ...stop, line: 0 }] })).toBe("stop 1 needs a line, counted from 1");
    expect(parseTour({ stops: [{ ...stop, endLine: 2 }] })).toContain("stop 1 has an endLine");
    expect(parseTour({ stops: [{ ...stop, explanation: "  " }] })).toBe("stop 1 needs an explanation");
    expect(parseTour({ stops: Array.from({ length: 51 }, () => stop) })).toContain("at most 50");
  });

  test("a null end line is no end line", () => {
    const tour = parseTour({ stops: [{ path: "a.ts", line: 3, endLine: null, explanation: "x" }] }) as Tour;
    expect(tour.stops[0].endLine).toBe(3);
  });
});

describe("the card of a stop", () => {
  test("it takes a header, the explanation and a row of buttons", () => {
    expect(stopRows(sampleTour().stops[0])).toBe(2 + 1);
  });

  test("a long explanation is cut with an ellipsis", () => {
    const stop = { ...sampleTour().stops[0], explanation: Array.from({ length: 30 }, (_, index) => `line ${index}`).join("\n") };
    const lines = explanationLines(stop);
    expect(lines).toHaveLength(EXPLANATION_LINES);
    expect(lines[EXPLANATION_LINES - 1].endsWith("…")).toBe(true);
  });

  test("the heading says where the tour is, and the place is as people count lines", () => {
    const tour = sampleTour();
    expect(stopHeading(tour, 0)).toBe("Stop 1 of 3: The helper");
    expect(stopHeading(tour, 1)).toBe("Stop 2 of 3");
    expect(stopPlace(tour.stops[0])).toBe("src/util.ts:2-4");
    expect(stopPlace(tour.stops[1])).toBe("src/index.ts:5");
    expect(describeStop(tour, 1)).toBe("Stop 2 of 3, src/index.ts:5.\nThe caller passes a question mark.");
  });
});

/** A host with one document per path that records what is drawn, and the highlight decorations too. */
class DrawingHost implements DocumentHost {
  documents = new Map<string, DocumentSummary>();
  /** The newest decorations by `id:source`. */
  drawn = new Map<string, Decoration[]>();

  async open(path: string): Promise<DocumentSummary> {
    const existing = this.documents.get(path);
    if (existing) {
      return existing;
    }
    const summary = { id: this.documents.size + 1, path, title: path.split("/").pop() as string, dirty: false };
    this.documents.set(path, summary);
    return summary;
  }

  async close(): Promise<void> {}
  async save(): Promise<void> {}
  async setDecorations(id: number, source: string, decorations: Decoration[]): Promise<void> {
    this.drawn.set(`${id}:${source}`, decorations);
  }
  async openText(): Promise<DocumentSummary> {
    throw new Error("not used");
  }
  async text(): Promise<string> {
    return "";
  }
  async setText(): Promise<void> {}
  async reload(): Promise<void> {}
  async sync(): Promise<boolean> {
    return false;
  }

  onEvent(_handler: (event: DocumentEvent) => void): () => void {
    return () => {};
  }
}

interface Setup {
  editor: EditorService;
  host: DrawingHost;
  service: TourService;
}

/** The tour service over a real editor service and a recording host. */
async function setUp(): Promise<Setup> {
  const root = new RootContext();
  const host = new DrawingHost();
  const setup = { host } as unknown as Setup;
  await root.plugin({
    name: "tour-test",
    apply(ctx: Context) {
      setup.editor = new EditorService(ctx, host, new LayoutService(ctx, "editor", null));
      setup.service = new TourService(ctx, setup.editor, { selectedWorktree: () => ({ path: WORKTREE }) });
    },
  });
  return setup;
}

/** The kinds of what is drawn in a document for the tour, or null when nothing was ever drawn. */
function cardIn(setup: Setup, documentId: number): Decoration[] | undefined {
  return setup.host.drawn.get(`${documentId}:${TOUR_SOURCE}`);
}

describe("walking a tour", () => {
  test("starting opens the first stop at its lines and draws the card above the first of them", async () => {
    const setup = await setUp();
    const told = await setup.service.start(sampleTour());
    expect(setup.editor.active()?.path).toBe(`${WORKTREE}/src/util.ts`);
    expect(setup.editor.pendingReveal()).toEqual({ documentId: 1, line: 1, character: 0 });
    // The range is highlighted by the editor's own pointing, the card by the tour's block.
    expect(setup.host.drawn.get("1:editor.pointed")).toHaveLength(2);
    expect(cardIn(setup, 1)).toEqual([
      { kind: "block", start: { row: 1, column: 0 }, placement: "above", lines: ["", "", ""], tone: "filler", key: "tour:stop" },
    ]);
    expect(setup.service.view()).toMatchObject({ index: 0, problem: "" });
    expect(told).toContain("3 stops");
    expect(told).toContain("do not send the stops again");
  });

  test("going on moves the card to the next file and takes it off the last", async () => {
    const setup = await setUp();
    await setup.service.start(sampleTour());
    const told = await setup.service.next();
    expect(setup.editor.active()?.path).toBe(`${WORKTREE}/src/index.ts`);
    expect(cardIn(setup, 1)).toEqual([]);
    expect(cardIn(setup, 2)).toHaveLength(1);
    expect(told).toContain("Stop 2 of 3");
  });

  test("going back stays on the first stop when there is nothing before it", async () => {
    const setup = await setUp();
    await setup.service.start(sampleTour());
    await setup.service.next();
    await setup.service.previous();
    expect(setup.service.view()?.index).toBe(0);
    await setup.service.previous();
    expect(setup.service.view()?.index).toBe(0);
    expect(cardIn(setup, 1)).toHaveLength(1);
  });

  test("an absolute path is opened as it is", async () => {
    const setup = await setUp();
    await setup.service.start(sampleTour());
    await setup.service.goTo(3);
    expect(setup.editor.active()?.path).toBe("/elsewhere/notes.md");
  });

  test("going on from the last stop ends the tour", async () => {
    const setup = await setUp();
    await setup.service.start(sampleTour());
    await setup.service.goTo(3);
    const told = await setup.service.next();
    expect(told).toContain("last stop");
    expect(setup.service.view()).toBeNull();
    // The notes are the second file opened, since the second stop was skipped over.
    expect(cardIn(setup, 2)).toEqual([]);
  });

  test("ending takes the card away and says no tour is running", async () => {
    const setup = await setUp();
    await setup.service.start(sampleTour());
    await setup.service.end();
    expect(setup.service.view()).toBeNull();
    expect(cardIn(setup, 1)).toEqual([]);
    expect(setup.service.status()).toBe("No tour is running.");
  });

  test("a stop that does not exist is refused with the range there is", async () => {
    const setup = await setUp();
    await setup.service.start(sampleTour());
    await expect(setup.service.goTo(9)).rejects.toThrow("stops 1 to 3");
    expect(setup.service.view()?.index).toBe(0);
  });

  test("a new tour replaces the running one", async () => {
    const setup = await setUp();
    await setup.service.start(sampleTour());
    await setup.service.next();
    await setup.service.start({ title: "Other", stops: [sampleTour().stops[0]] });
    expect(setup.service.view()).toMatchObject({ index: 0 });
    expect(setup.service.view()?.tour.title).toBe("Other");
    expect(cardIn(setup, 2)).toEqual([]);
  });
});

describe("the tools", () => {
  const stops = [
    { path: "src/util.ts", line: 2, endLine: 4, title: "The helper", explanation: "greet now takes the punctuation." },
    { path: "src/index.ts", line: 5, explanation: "The caller passes a question mark." },
  ];

  /** The tool of a name. */
  async function tool(setup: Setup, name: string) {
    const found = tourTools(setup.service).find((candidate) => candidate.name === name);
    expect(found).toBeDefined();
    return found!;
  }

  test("startTour shows the tour, and a call with a mistake fails with the sentence for the agent", async () => {
    const setup = await setUp();
    const start = await tool(setup, "startTour");
    await expect(start.run({ stops: [{ path: "a.ts" }] })).rejects.toThrow("stop 1 needs a line");
    expect(setup.service.view()).toBeNull();
    const told = await start.run({ title: "Greeting", stops });
    expect(told).toContain("2 stops");
    expect(setup.service.view()?.tour.stops).toHaveLength(2);
  });

  test("tourStatus says where the user is, wherever they moved to by themselves", async () => {
    const setup = await setUp();
    await (await tool(setup, "tourStatus")).run({}).then((text) => expect(text).toBe("No tour is running."));
    await (await tool(setup, "startTour")).run({ stops });
    await setup.service.next();
    const status = await (await tool(setup, "tourStatus")).run({});
    expect(status).toBe("Stop 2 of 2, src/index.ts:5.\nThe caller passes a question mark.");
  });

  test("tourStop moves the user by number or by step, and ends the tour", async () => {
    const setup = await setUp();
    await (await tool(setup, "startTour")).run({ stops });
    const stop = await tool(setup, "tourStop");
    expect(await stop.run({ stop: 2 })).toContain("Stop 2 of 2");
    expect(await stop.run({ step: "previous" })).toContain("Stop 1 of 2");
    expect(await stop.run({ step: "next" })).toContain("Stop 2 of 2");
    await expect(stop.run({})).rejects.toThrow("needs a stop number");
    expect(await stop.run({ step: "end" })).toBe("The tour is ended.");
    expect(setup.service.view()).toBeNull();
  });
});
