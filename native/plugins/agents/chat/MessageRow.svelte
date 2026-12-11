<script lang="ts">
  // The agent's reply: its prose (drawn here, or by the prose rows before this one when it is
  // text), the files the turn changed when it is the turn's last reply, and under them, while the
  // pointer is over it, a button to copy it and its time. The row keeps the room for those, so it
  // does not change height as the pointer moves. Ported from neo-gui (neoworks-harness apps/gui,
  // transcript/MessageRow.svelte).
  import { Text, View } from "@neoworks/svelte-gpui/ui";
  import type { ViewItem } from "@suite/protocol/types";
  import { palette } from "../palette";
  import AgentItem from "./AgentItem.svelte";
  import ChangedFiles from "./ChangedFiles.svelte";
  import { componentText } from "./components";
  import CopyButton from "./CopyButton.svelte";
  import { clockTime } from "./format";
  import ItemFrame from "./ItemFrame.svelte";
  import { chatView } from "./viewState";
  import type { FileChange } from "./work";

  interface Props {
    item: ViewItem;
    /** The turn's last reply, which carries the files the turn changed. */
    final: boolean;
    changes: FileChange[];
    at?: number;
    /** Its text was drawn by the prose rows before this one. */
    split?: boolean;
  }

  let { item, final, changes, at, split = false }: Props = $props();

  const p = palette;

  let hover = $state(false);
  const shown = $derived(hover || chatView.hoveredReply === item.ref);
</script>

<ItemFrame gap={8}>
  <View style={{ paddingTop: split ? 0 : 6 }} onhover={(over: boolean) => (hover = over)}>
    {#if !split}
      <AgentItem {item} />
    {/if}
    {#if final && changes.length > 0}
      <ChangedFiles files={changes} />
    {/if}
    <View style={{ direction: "row", align: "center", gap: 6, paddingX: 4, paddingTop: 2, opacity: shown ? 1 : 0, color: p.muted }}>
      <CopyButton text={componentText(item.component)} size={22} />
      {#if at !== undefined}
        <Text style={{ fontSize: 12 }}>{clockTime(at)}</Text>
      {/if}
    </View>
  </View>
</ItemFrame>
