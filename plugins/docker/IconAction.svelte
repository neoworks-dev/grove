<!-- A small icon button with a tooltip that says what it does, as the rows and headers of the pane use. -->
<script lang="ts">
  import { Button, Icon, Tooltip } from "@neoworks/svelte-gpui/ui";
  import { colors, radius } from "../theme/tokens";

  interface Props {
    icon: string;
    label: string;
    onpress: () => void;
    /** Lit, for a toggle that is on. */
    active?: boolean;
    disabled?: boolean;
    /** Colours the icon when hovered, for the ones that destroy. */
    danger?: boolean;
  }

  let { icon, label, onpress, active = false, disabled = false, danger = false }: Props = $props();

  const style = $derived.by(() => {
    const base = { size: 24, align: "center", justify: "center", radius: radius.sm, shrink: 0 } as const;
    if (disabled) {
      return { ...base, color: colors.dim, opacity: 0.4 };
    }
    if (active) {
      return { ...base, color: colors.text, background: colors.elevated };
    }
    return { ...base, color: colors.dim };
  });
  const hover = $derived.by(() => {
    if (danger) {
      return { background: colors.redSoft, color: colors.red };
    }
    return { background: colors.hover, color: colors.text };
  });

  /** Acts unless the button is greyed out. */
  function press(): void {
    if (!disabled) {
      onpress();
    }
  }
</script>

<Tooltip text={label}>
  <Button {style} {hover} onpress={press}>
    <Icon svg={icon} size={14} />
  </Button>
</Tooltip>
