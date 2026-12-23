<!-- Says in the header that there is a newer Grove, with what to do about it in its tooltip. Draws nothing otherwise. -->
<script lang="ts">
  import { Text, Tooltip, View } from "@neoworks/svelte-gpui/ui";
  import { colors, fontSize, radius } from "../theme/tokens";
  import type { UpdateCheck } from "./updates";

  let { updates }: { updates: UpdateCheck } = $props();

  const notice = $derived(updates.notice());
</script>

{#if notice !== null}
  <Tooltip text={notice.detail}>
    <View style={{ paddingX: 8, paddingY: 2, marginRight: 4, radius: radius.sm, background: colors.hover }}>
      <Text style={{ fontSize: fontSize.xxs, color: colors.accent, nowrap: true }}>{notice.label}</Text>
    </View>
  </Tooltip>
{/if}
