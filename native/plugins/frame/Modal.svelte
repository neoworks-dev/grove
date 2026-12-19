<!--
  A dimmed window with a card on it, for anything that takes the window until it is done: the
  picker, the palette, settings, prompts. Every one of them goes through this so none of them leaks
  to the panes below.

  - It is an overlay over the whole window, because only an overlay keeps the pointer from what is
    below it: under a plain view the editor still hovers, scrolls and shows its text cursor.
  - It takes every button going down, because the panes focus themselves on `down` and would pull
    the keyboard away from the modal's field.
  - A press on the dim closes it. The card is the child, and must take its own presses (an
    `onpress`, even an empty one) or a press on it reaches the dim.
  - While it is open, panes do not take the keyboard back (see `modal.ts`).
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { window } from "@neoworks/svelte-gpui";
  import { Overlay, View } from "@neoworks/svelte-gpui/ui";
  import type { Style } from "@neoworks/svelte-gpui/ui";
  import { colors } from "../theme/tokens";
  import { holdModal } from "./modal";

  interface Props {
    /** A press on the dim around the card. */
    onclose: () => void;
    /** Where the card sits: centred, or near the top with `top` pixels above it. */
    top?: number;
    /** The dim's colour, the theme's scrim unless given. */
    scrim?: string;
    children: Snippet;
  }

  let { onclose, top, scrim, children }: Props = $props();

  $effect(() => holdModal());

  /** The dim's layout: the card centred, or held `top` pixels below the window's top edge. */
  function placement(): Style {
    if (top === undefined) {
      return { align: "center", justify: "center" };
    }
    return { align: "center", paddingTop: top };
  }

  /** The dim's colour. */
  function scrimColor(): string {
    if (scrim === undefined) {
      return colors.scrim;
    }
    return scrim;
  }

  /** Takes a button going down anywhere so it stops here instead of focusing a pane below. */
  function keepFromPanes(): void {}
</script>

<Overlay at={[0, 0]} flip={false} shift={false} margin={0} style={{ width: window.size.width, height: window.size.height }}>
  <View
    style={{ size: "full", ...placement(), background: scrimColor(), cursor: "default" }}
    onpress={() => onclose()}
    ondown={keepFromPanes}
  >
    {@render children()}
  </View>
</Overlay>
