<script lang="ts" module>
  /** The context key under which a frame says that what is drawn in it is framed already. */
  const FRAMED = Symbol("grove.agents.chat.framed");
</script>

<script lang="ts">
  // The room around one chat item, whatever it is: the conversation's column, centred and at most
  // COLUMN_WIDTH wide with room at the sides, and space below. The column's width is set in pixels
  // from the chat's width, not as a share of it: inside a list row a percentage width is resolved
  // late, so text was measured wider than it is drawn and the row came out shorter than its text.
  // A row made of items (a reply with the files it changed) frames them once.
  import { getContext, setContext, type Snippet } from "svelte";
  import { View } from "@neoworks/svelte-gpui/ui";
  import { useColumn } from "./context";

  let { children, gap = 16 }: { children: Snippet; gap?: number } = $props();

  /** The column's widest. */
  const COLUMN_WIDTH = 736;
  /** The room either side of the column. */
  const SIDE = 16;

  const framed = getContext<boolean | undefined>(FRAMED) === true;
  setContext(FRAMED, true);

  const chatColumn = useColumn();
  const width = $derived(Math.max(0, Math.min(COLUMN_WIDTH, chatColumn.width - SIDE * 2)));
</script>

{#if framed}
  {@render children()}
{:else}
  <View style={{ align: "center", paddingBottom: gap }}>
    <View style={{ width }}>
      {@render children()}
    </View>
  </View>
{/if}
