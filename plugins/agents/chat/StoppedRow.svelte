<script lang="ts">
  // "You stopped after 12s": what a turn that the user cancelled says in place of its notice.
  // Ported from neo-gui (neoworks-harness apps/gui, transcript/StoppedRow.svelte).
  import { Text, View } from "@neoworks/svelte-gpui/ui";
  import { palette } from "../palette";
  import ItemFrame from "./ItemFrame.svelte";
  import { softBorder } from "./layout";

  let { label }: { label: string } = $props();

  const p = palette;
</script>

<ItemFrame gap={8}>
  <View style={{ paddingX: 4, paddingTop: 4, paddingBottom: 8, borderBottomWidth: 1, borderColor: softBorder(p), fontSize: p.text.body, color: p.muted }}>
    <Text>{label}</Text>
  </View>
</ItemFrame>
