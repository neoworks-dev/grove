<!-- A small square button with an icon, lit while what it switches is on. -->
<script lang="ts">
  import { Button, Icon, Tooltip } from "@neoworks/svelte-gpui/ui";
  import { colors, radius } from "../theme/tokens";

  interface Props {
    icon: string;
    /** What the button does, shown on hover. */
    label: string;
    onpress: () => void;
    active?: boolean;
    disabled?: boolean;
  }

  let { icon, label, onpress, active = false, disabled = false }: Props = $props();

  const look = $derived.by(() => {
    const base = { width: 24, height: 24, align: "center", justify: "center", radius: radius.sm, shrink: 0, color: colors.muted } as const;
    if (active) {
      return { ...base, background: colors.elevated, color: colors.text };
    }
    return base;
  });
</script>

<Tooltip text={label} anchorStyle={{ alignSelf: "center", shrink: 0 }}>
  <Button style={look} hover={{ background: colors.hover, color: colors.text }} {disabled} disabledStyle={{ color: colors.faint }} {onpress}>
    <Icon svg={icon} size={14} />
  </Button>
</Tooltip>
