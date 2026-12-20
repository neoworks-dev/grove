// The `tour` service: a guided tour of code that an agent starts and the user steps through. The
// agent sends the whole tour once; the service shows one stop at a time, opening the file with the
// stop's lines highlighted and a card above them that says what is worth knowing, with buttons to
// go back, go on and end the tour. Stepping needs no agent turn, so the agent is only asked when
// the user has a question, and can read where the user is. State is plain fields with a change
// signal, never `$state`.

import { Service, type Context } from "@neoworks/extension-system";
import { createChangeSignal, type ChangeSignal } from "../../kernel/reactive";
import type { EditorService } from "../editor/service";
import { TOUR_SOURCE, describeStop, stopDecorations, type Tour } from "./model";

declare module "@neoworks/extension-system" {
  interface Context {
    tour: TourService;
  }
}

/** What the service needs to know about worktrees. */
export interface TourWorkspace {
  selectedWorktree(): { path: string } | null;
}

/** Where a tour stands: which stop it is at. */
export interface TourView {
  tour: Tour;
  /** The stop shown, counted from zero. */
  index: number;
  /** Why the stop could not be shown, empty when it could. */
  problem: string;
}

export class TourService extends Service {
  private current: TourView | null = null;
  /** The file the card is drawn in, so it can be taken off when the tour moves on. */
  private drawnIn: string | null = null;
  /** Counts moves, so a file that opens late for a stop the user has left is not drawn. */
  private moves = 0;
  private changes: ChangeSignal = createChangeSignal();

  constructor(
    ctx: Context,
    private editor: EditorService,
    private workspace: TourWorkspace,
  ) {
    super(ctx, "tour");
  }

  /** Where the tour is, or null when none is running. Reactive. */
  view(): TourView | null {
    this.changes.track();
    return this.current;
  }

  /** Starts a tour at its first stop, replacing the one running. Resolves to what the agent is told. */
  async start(tour: Tour): Promise<string> {
    this.current = { tour, index: 0, problem: "" };
    this.changes.notify();
    await this.show(0);
    const view = this.current;
    if (view !== null && view.problem !== "") {
      return `The tour has ${tour.stops.length} stops, but its first one could not be shown: ${view.problem}`;
    }
    return (
      `The tour has ${tour.stops.length} stops and is showing the first. The user steps through it with Back and Next in the editor, ` +
      "so do not wait on it and do not send the stops again. When they ask a question, call tourStatus to see which stop they are on."
    );
  }

  /** What the agent is told about where the user is, or that no tour is running. */
  status(): string {
    const view = this.current;
    if (view === null) {
      return "No tour is running.";
    }
    return describeStop(view.tour, view.index);
  }

  /** Shows the next stop; at the last one the tour ends. Resolves to what the agent is told. */
  async next(): Promise<string> {
    const view = this.current;
    if (view === null) {
      return "No tour is running.";
    }
    if (view.index + 1 >= view.tour.stops.length) {
      await this.end();
      return "That was the last stop, and the tour is over.";
    }
    await this.show(view.index + 1);
    return this.status();
  }

  /** Shows the stop before this one, or stays on the first. */
  async previous(): Promise<string> {
    const view = this.current;
    if (view === null) {
      return "No tour is running.";
    }
    await this.show(Math.max(0, view.index - 1));
    return this.status();
  }

  /** Shows a stop by its number, counted from one. Rejects with a sentence when there is none. */
  async goTo(stopNumber: number): Promise<string> {
    const view = this.current;
    if (view === null) {
      return "No tour is running.";
    }
    if (!Number.isInteger(stopNumber) || stopNumber < 1 || stopNumber > view.tour.stops.length) {
      throw new Error(`the tour has stops 1 to ${view.tour.stops.length}, and there is no stop ${stopNumber}`);
    }
    await this.show(stopNumber - 1);
    return this.status();
  }

  /** Ends the tour and takes its card off the editor. */
  async end(): Promise<void> {
    this.moves += 1;
    this.current = null;
    this.changes.notify();
    await this.clearCard();
  }

  /** The absolute path of a stop's file. */
  private absolutePath(path: string): string {
    if (path.startsWith("/")) {
      return path;
    }
    const worktree = this.workspace.selectedWorktree();
    if (worktree === null) {
      return path;
    }
    return `${worktree.path}/${path}`;
  }

  /** Moves the tour to a stop: opens its file at its lines, and draws the card above them. */
  private async show(index: number): Promise<void> {
    const view = this.current;
    if (view === null) {
      return;
    }
    this.moves += 1;
    const move = this.moves;
    const stop = view.tour.stops[index];
    const path = this.absolutePath(stop.path);
    this.current = { tour: view.tour, index, problem: "" };
    this.changes.notify();
    await this.clearCard();
    await this.editor.reveal(path, stop.line - 1, 0, stop.endLine - 1);
    if (move !== this.moves) {
      return;
    }
    if (this.editor.bufferAt(path) === null) {
      this.current = { tour: view.tour, index, problem: `${stop.path} could not be opened` };
      this.changes.notify();
      return;
    }
    this.drawnIn = path;
    await this.editor.setDecorations(path, TOUR_SOURCE, stopDecorations(stop));
  }

  /** Takes the card off the file it was drawn in. */
  private async clearCard(): Promise<void> {
    const path = this.drawnIn;
    if (path === null) {
      return;
    }
    this.drawnIn = null;
    await this.editor.setDecorations(path, TOUR_SOURCE, []);
  }
}
