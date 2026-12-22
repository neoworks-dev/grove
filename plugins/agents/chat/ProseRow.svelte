<script lang="ts">
  // One top-level block of the agent's reply (rows.ts splitMessages), drawn as the reply draws its
  // text, so the reply reads as one: plain prose, no bubble, the guest's name, if any, over its
  // first block. The pointer over it counts as over the reply, for the copy button under the last
  // block. Ported from neo-gui (neoworks-harness apps/gui, transcript/ProseRow.svelte).
  import type { Block } from "@suite/protocol/types";
  import { Text, View } from "@neoworks/svelte-gpui/ui";
  import { palette } from "../palette";
  import Blocks from "./Blocks.svelte";
  import ItemFrame from "./ItemFrame.svelte";
  import { proseColor } from "./layout";
  import { chatView } from "./viewState";

  interface Props {
    /** The reply's item ref. */
    replyRef: string;
    block: Block;
    first: boolean;
    label?: string;
  }

  let { replyRef, block, first, label }: Props = $props();

  const p = palette;
</script>

<ItemFrame gap={0}>
  <View
    style={{ paddingTop: first ? 6 : p.space.m, paddingX: 4, gap: p.space.s, color: proseColor(p), fontSize: p.text.body }}
    onhover={(over: boolean) => chatView.hoverReply(replyRef, over)}
  >
    {#if label}
      <Text style={{ color: p.muted, fontSize: 12, fontWeight: "medium" }}>{label}</Text>
    {/if}
    <Blocks blocks={[block]} size={p.text.body} ref={replyRef} />
  </View>
</ItemFrame>
