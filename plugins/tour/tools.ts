// The tools an agent guides a tour with: `grove.startTour` sends the whole tour once, and
// `grove.tourStatus` and `grove.tourStop` let it see and move where the user is. The user steps
// through the stops themselves, from the card in the editor.

import type { AppTool } from "../agents/contributions";
import { parseTour } from "./model";
import type { TourService } from "./service";

/** The tools of the tour. */
export function tourTools(tour: TourService): AppTool[] {
  return [startTourTool(tour), tourStatusTool(tour), tourStopTool(tour)];
}

/** `grove.startTour`: shows a guided tour of code, one stop at a time. */
function startTourTool(tour: TourService): AppTool {
  return {
    name: "startTour",
    description:
      "Walks the user through code, such as a pull request, one stop at a time. Send every stop at once: Grove opens the first with its lines highlighted and a card above them that carries your explanation, and the user goes on and back with the card's buttons, so you do not send the stops again. Pick a reading order that builds understanding, usually the core of the change first and its callers and tests after, and explain why each part is the way it is, not what each line does. The files are read from the shown worktree, so check the pull request out first (checkoutBranch) when it is not what is on disk. Call tourStatus to see which stop the user is on when they ask something.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "What the tour is about, such as the pull request's title" },
        stops: {
          type: "array",
          description: "The stops in the order they are walked, at most 50",
          items: {
            type: "object",
            properties: {
              path: { type: "string", description: "Absolute, or relative to the shown worktree" },
              line: { type: "number", description: "The first line of the code to show, from 1" },
              endLine: { type: "number", description: "The last line of the code to show, from 1; leave out for one line" },
              title: { type: "string", description: "A few words naming the stop" },
              explanation: { type: "string", description: "What the user should understand about these lines, in a few short sentences" },
            },
            required: ["path", "line", "explanation"],
          },
        },
      },
      required: ["stops"],
    },
    async run(args) {
      const parsed = parseTour(args);
      if (typeof parsed === "string") {
        throw new Error(parsed);
      }
      return tour.start(parsed);
    },
  };
}

/** `grove.tourStatus`: says which stop of the tour the user is on. */
function tourStatusTool(tour: TourService): AppTool {
  return {
    name: "tourStatus",
    description: "Says which stop of the running tour the user is on, with its place and explanation, so a question they ask is answered about the right code.",
    inputSchema: { type: "object", properties: {} },
    async run() {
      return tour.status();
    },
  };
}

/** `grove.tourStop`: moves the user to another stop, or ends the tour. */
function tourStopTool(tour: TourService): AppTool {
  return {
    name: "tourStop",
    description:
      "Moves the user to another stop of the running tour, for when an answer is about code elsewhere in it, or ends the tour. Give stop (counted from 1), or step as next, previous or end.",
    inputSchema: {
      type: "object",
      properties: {
        stop: { type: "number", description: "The stop to show, from 1" },
        step: { type: "string", enum: ["next", "previous", "end"], description: "Move one stop on or back, or end the tour" },
      },
    },
    async run(args) {
      const stop = args["stop"];
      if (typeof stop === "number") {
        return tour.goTo(stop);
      }
      const step = args["step"];
      if (step === "next") {
        return tour.next();
      }
      if (step === "previous") {
        return tour.previous();
      }
      if (step === "end") {
        await tour.end();
        return "The tour is ended.";
      }
      throw new Error("tourStop needs a stop number, or a step of next, previous or end");
    },
  };
}
