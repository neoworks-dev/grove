<!-- Why the last checkout from the palette did not happen, in the status bar until it is pressed. Empty until there is something. -->
<script lang="ts">
  import { Button, Text } from "@neoworks/svelte-gpui/ui";
  import { colors, fontSize, radius } from "../theme/tokens";
  import type { CheckoutService } from "./service";

  let { checkout }: { checkout: CheckoutService } = $props();

  const notice = $derived(checkout.notice());
</script>

{#if notice !== ""}
  <Button
    style={{ paddingX: 4, radius: radius.sm, maxWidth: 640 }}
    hover={{ background: colors.hover }}
    onpress={() => checkout.clearNotice()}
  >
    <Text style={{ fontSize: fontSize.xs, color: colors.red, truncate: true, nowrap: true }}>{notice}</Text>
  </Button>
{/if}
