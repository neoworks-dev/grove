<script lang="ts">
  // The agent's reply as plain prose, without a bubble, under the name of the guest it is from, if
  // any. A reply of plain text is drawn by ProseRow a block at a time; this draws the rest.
  import { Text, View } from "@neoworks/svelte-gpui/ui";
  import type { ViewItem } from "@suite/protocol/types";
  import { palette } from "../palette";
  import Component from "./Component.svelte";
  import ItemFrame from "./ItemFrame.svelte";
  import { PREVIEW_LINES, proseColor } from "./layout";
  import { chatView } from "./viewState";

  let { item }: { item: ViewItem } = $props();

  const p = palette;

  const isText = $derived(item.component.type === "text");

  /** Lines of code a reply that is not text shows before "… N more lines"; all once results are shown in full. */
  function limit(): number | undefined {
    if (isText || chatView.expanded) {
      return undefined;
    }
    return PREVIEW_LINES;
  }
</script>

<ItemFrame gap={isText ? 8 : 16}>
  <View style={{ paddingX: 4, gap: p.space.s, color: proseColor(p) }}>
    {#if item.label}
      <Text style={{ color: p.muted, fontSize: 12, fontWeight: "medium" }}>{item.label}</Text>
    {/if}
    <Component component={item.component} ref={item.ref} limit={limit()} />
  </View>
</ItemFrame>
