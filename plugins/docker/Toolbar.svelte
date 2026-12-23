<!--
  The top of a Docker pane over a list: the four tabs, a reload button, and under them the box that
  filters the list, with the toggle for stopped containers. A narrow pane shows the tabs as icons.
-->
<script lang="ts">
  import { Button, Icon, Input, Text, Tooltip, View } from "@neoworks/svelte-gpui/ui";
  import arrowClockwise from "@phosphor-icons/core/regular/arrow-clockwise.svg";
  import cube from "@phosphor-icons/core/regular/cube.svg";
  import eye from "@phosphor-icons/core/regular/eye.svg";
  import eyeSlash from "@phosphor-icons/core/regular/eye-slash.svg";
  import hardDrives from "@phosphor-icons/core/regular/hard-drives.svg";
  import magnifyingGlass from "@phosphor-icons/core/regular/magnifying-glass.svg";
  import network from "@phosphor-icons/core/regular/network.svg";
  import stack from "@phosphor-icons/core/regular/stack.svg";
  import { untrack } from "svelte";
  import { colors, fontSize, radius } from "../theme/tokens";
  import IconAction from "./IconAction.svelte";
  import { TABS, type Tab } from "./model";

  interface Props {
    tab: Tab;
    filter: string;
    showStopped: boolean;
    narrow: boolean;
    /** Whether the box was asked to take the keyboard. */
    focusRequested: boolean;
    onfocused: () => void;
    ontab: (tab: Tab) => void;
    onfilter: (filter: string) => void;
    ontyping: (typing: boolean) => void;
    onstopped: () => void;
    onreload: () => void;
    /** Enter or Escape in the box: back to the list. */
    onleave: () => void;
  }

  let { tab, filter, showStopped, narrow, focusRequested, onfocused, ontab, onfilter, ontyping, onstopped, onreload, onleave }: Props =
    $props();

  const LABELS: Record<Tab, string> = { containers: "Containers", images: "Images", volumes: "Volumes", networks: "Networks" };
  const ICONS: Record<Tab, string> = { containers: cube, images: stack, volumes: hardDrives, networks: network };

  let field: Input | undefined = $state();

  // A command or `/` asks for the box.
  $effect(() => {
    if (focusRequested && field !== undefined) {
      untrack(() => {
        field?.focus();
        onfocused();
      });
    }
  });

  /** The style of a tab, lit when its list is shown. */
  function chip(active: boolean) {
    const base = { height: 24, paddingX: 8, align: "center", justify: "center", radius: radius.sm, fontSize: fontSize.xs } as const;
    if (active) {
      return { ...base, background: colors.elevated, color: colors.text };
    }
    return { ...base, background: "transparent", color: colors.muted };
  }

  const stoppedLabel = $derived.by(() => {
    if (showStopped) {
      return "Hide stopped containers";
    }
    return "Show stopped containers";
  });
  const stoppedIcon = $derived.by(() => {
    if (showStopped) {
      return eye;
    }
    return eyeSlash;
  });
</script>

<View style={{ shrink: 0, gap: 6, paddingX: 8, paddingY: 6, borderBottomWidth: 1, borderColor: colors.lineFaint }}>
  <View style={{ direction: "row", align: "center", gap: 2 }}>
    {#each TABS as entry (entry)}
      {#if narrow}
        <Tooltip text={LABELS[entry]}>
          <Button style={chip(tab === entry)} hover={{ background: colors.hover }} onpress={() => ontab(entry)}>
            <Icon svg={ICONS[entry]} size={14} />
          </Button>
        </Tooltip>
      {:else}
        <Button style={chip(tab === entry)} hover={{ background: colors.hover }} onpress={() => ontab(entry)}>
          <Text>{LABELS[entry]}</Text>
        </Button>
      {/if}
    {/each}
    <View style={{ flex: 1 }} />
    <IconAction icon={arrowClockwise} label="Read again" onpress={onreload} />
  </View>
  <View style={{ direction: "row", align: "center", gap: 6 }}>
    <View
      style={{ direction: "row", align: "center", gap: 6, flex: 1, minWidth: 0, height: 26, paddingX: 8, radius: radius.sm, background: colors.input, borderWidth: 1, borderColor: colors.line }}
    >
      <Icon svg={magnifyingGlass} size={13} color={colors.dim} />
      <Input
        bind:this={field}
        value={filter}
        placeholder={`Filter ${LABELS[tab].toLowerCase()}`}
        oninput={(value: string) => onfilter(value)}
        onsubmit={() => onleave()}
        onfocus={() => ontyping(true)}
        onblur={() => ontyping(false)}
        onkey={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onfilter("");
            onleave();
          }
        }}
        style={{ flex: 1, minWidth: 0, fontSize: fontSize.xs }}
      />
    </View>
    {#if tab === "containers"}
      <IconAction icon={stoppedIcon} label={stoppedLabel} active={showStopped} onpress={onstopped} />
    {/if}
  </View>
</View>
