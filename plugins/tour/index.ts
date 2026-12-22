// The tour plugin: guided tours of code that an agent starts with `grove.startTour` and the user
// steps through from a card in the editor, one stop at a time. It offers the agent three tools:
// to start a tour, to see which stop the user is on, and to move them.

import type { Context } from "@neoworks/extension-system";
import { TourService } from "./service";
import TourCard from "./TourCard.svelte";
import { tourTools } from "./tools";

export const tour = {
  name: "tour",
  inject: ["slots", "editor", "workspace", "agents"],
  apply(ctx: Context) {
    const service = new TourService(ctx, ctx.editor, ctx.workspace);
    ctx.slots.register("editor.overlay", { id: "tour.card", component: TourCard, props: { tour: service } });
    ctx.effect(() => ctx.agents.registerTools(tourTools(service)), "tour.tools");
  },
};
