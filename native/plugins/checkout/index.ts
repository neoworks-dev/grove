// The checkout plugin: the `checkout` service and the "Check out branch" command, which lists the
// repository's local and remote branches in the palette. The GitHub pane's button and the agents'
// `grove.checkoutBranch` tool call the same service. A refusal shows in the status bar.

import type { Context } from "@neoworks/extension-system";
import { runOnHost } from "../github/host";
import { gpuiBranchesHost } from "./branchesHost";
import CheckoutNotice from "./CheckoutNotice.svelte";
import { CheckoutService } from "./service";

export const checkout = {
  name: "checkout",
  inject: ["commands", "palette", "slots", "workspace"],
  apply(ctx: Context) {
    const service = new CheckoutService(ctx, { git: gpuiBranchesHost(), runGh: runOnHost });
    ctx.slots.register("statusbar", { id: "checkout.notice", order: 25, component: CheckoutNotice, props: { checkout: service } });
    ctx.commands.register({
      id: "checkout.branch",
      title: "Git: Check out branch",
      group: "Git",
      keywords: "switch change branch remote git",
      run: () => service.pickBranch(),
    });
  },
};
