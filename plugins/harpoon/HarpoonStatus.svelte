<!--
  The open file's place among the marks, such as `Harpoon 2/4`, which opens the quick menu when
  pressed. For a moment after a harpoon command it says what happened instead. Nothing otherwise.
-->
<script lang="ts">
  import TextItem from "../statusbar/TextItem.svelte";
  import type { HarpoonService } from "./service";

  let { harpoon }: { harpoon: HarpoonService } = $props();

  const text = $derived.by(() => {
    const notice = harpoon.notice();
    if (notice !== "") {
      return notice;
    }
    const slot = harpoon.currentSlot();
    if (slot === -1) {
      return "";
    }
    return `Harpoon ${slot + 1}/${harpoon.marks().length}`;
  });
</script>

{#if text !== ""}
  <TextItem {text} onpress={() => harpoon.openMenu()} />
{/if}
