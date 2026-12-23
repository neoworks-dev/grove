<!--
  The list of the shown tab: containers under their Compose projects, or images, volumes or
  networks with their size and what uses them.
-->
<script lang="ts">
  import { Text, View, List } from "@neoworks/svelte-gpui/ui";
  import arrowDown from "@phosphor-icons/core/regular/arrow-down.svg";
  import arrowUp from "@phosphor-icons/core/regular/arrow-up.svg";
  import trash from "@phosphor-icons/core/regular/trash.svg";
  import { untrack } from "svelte";
  import { colors, fontSize } from "../theme/tokens";
  import ContainerRowView from "./ContainerRow.svelte";
  import IconAction from "./IconAction.svelte";
  import { imageTitle, sizeText, toggleOf, type ContainerGroup, type ListEntry, type Port } from "./model";
  import type { ContainerAction } from "./service";

  interface Props {
    entries: ListEntry[];
    selected: string | null;
    busy: ReadonlySet<string>;
    width: number;
    /** What to say when there is nothing to list. */
    empty: string;
    onselect: (entry: ListEntry) => void;
    onopen: (entry: ListEntry, tab: "info" | "logs") => void;
    onremove: (entry: ListEntry) => void;
    onaction: (id: string, action: ContainerAction) => void;
    onshell: (id: string) => void;
    onport: (port: Port) => void;
    oncompose: (group: ContainerGroup, action: "up" | "down") => void;
  }

  let { entries, selected, busy, width, empty, onselect, onopen, onremove, onaction, onshell, onport, oncompose }: Props = $props();

  const ROW_HEIGHT = 44;

  let list: ReturnType<typeof List> | undefined = $state();

  // The keyboard's row stays in sight.
  $effect(() => {
    const at = entries.findIndex((entry) => entry.key === selected);
    // Untracked: scrolling reads the list's own state, which would rerun this for ever.
    if (at >= 0) {
      untrack(() => list?.scrollToIndex(at, { align: "nearest" }));
    }
  });

  /** The name of a group. */
  function groupTitle(group: ContainerGroup): string {
    if (group.project === null) {
      return "Not in a project";
    }
    return group.project;
  }

  /** How much of a group runs. */
  function groupCount(group: ContainerGroup): string {
    if (group.total === 0) {
      return "not created";
    }
    return `${group.running}/${group.total} running`;
  }

  /** The line under the name of an image, volume or network. */
  function detailOf(entry: ListEntry): string {
    if (entry.type === "image") {
      return [sizeText(entry.row.size), usedText(entry.row.usedBy)].join(" · ");
    }
    if (entry.type === "volume") {
      let size = "size not measured";
      if (entry.row.size !== null) {
        size = sizeText(entry.row.size);
      }
      return [size, entry.row.driver, usedText(entry.row.usedBy)].join(" · ");
    }
    if (entry.type === "network") {
      return [entry.row.driver, entry.row.subnet, usedText(entry.row.usedBy)].filter((part) => part !== "").join(" · ");
    }
    return "";
  }

  /** Who uses a thing. */
  function usedText(usedBy: string[]): string {
    if (usedBy.length === 0) {
      return "unused";
    }
    return `used by ${usedBy.join(", ")}`;
  }

  /** The name of an image, volume or network. */
  function titleOf(entry: ListEntry): string {
    if (entry.type === "image") {
      return imageTitle(entry.row);
    }
    if (entry.type === "volume" || entry.type === "network") {
      return entry.row.name;
    }
    return "";
  }

  /** The highlight of the keyboard's line. */
  function backgroundOf(entry: ListEntry, fallback: string): string {
    if (entry.key === selected) {
      return colors.elevated;
    }
    return fallback;
  }
</script>

{#if entries.length === 0}
  <View style={{ padding: 16 }}>
    <Text style={{ fontSize: fontSize.xs, color: colors.dim }}>{empty}</Text>
  </View>
{:else}
  <List bind:this={list} items={entries} rowHeight={ROW_HEIGHT} key={(entry: ListEntry) => entry.key} style={{ flex: 1, minHeight: 0 }}>
    {#snippet row(entry: ListEntry)}
      {#if entry.type === "group"}
        <View
          style={{ direction: "row", align: "center", gap: 8, height: ROW_HEIGHT, paddingX: 8, paddingTop: 8, background: backgroundOf(entry, "transparent"), borderBottomWidth: 1, borderColor: colors.lineFaint }}
          onpress={() => onselect(entry)}
        >
          <Text style={{ flex: 1, minWidth: 0, truncate: true, fontSize: fontSize.xs, fontWeight: "bold", color: colors.muted }}>{groupTitle(entry.group)}</Text>
          <Text style={{ shrink: 0, fontSize: fontSize.xxs, color: colors.dim }}>{groupCount(entry.group)}</Text>
          {#if entry.group.file !== null}
            <IconAction icon={arrowUp} label="Compose up (u)" onpress={() => oncompose(entry.group, "up")} />
            <IconAction icon={arrowDown} label="Compose down (d)" disabled={entry.group.total === 0} onpress={() => oncompose(entry.group, "down")} />
          {/if}
        </View>
      {:else if entry.type === "container"}
        <ContainerRowView
          row={entry.row}
          height={ROW_HEIGHT}
          selected={entry.key === selected}
          busy={busy.has(entry.row.id)}
          {width}
          onopen={() => onopen(entry, "info")}
          onlogs={() => onopen(entry, "logs")}
          ontoggle={() => onaction(entry.row.id, toggleOf(entry.row.state))}
          onrestart={() => onaction(entry.row.id, "restart")}
          onshell={() => onshell(entry.row.id)}
          onremove={() => onremove(entry)}
          {onport}
        />
      {:else}
        <View
          style={{ direction: "row", align: "center", gap: 8, height: ROW_HEIGHT, paddingLeft: 14, paddingRight: 8, cursor: "pointer", background: backgroundOf(entry, "transparent") }}
          hover={{ background: colors.hover }}
          onpress={() => onopen(entry, "info")}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text style={{ truncate: true, minWidth: 0, fontSize: fontSize.sm, color: colors.text }}>{titleOf(entry)}</Text>
            <Text style={{ truncate: true, minWidth: 0, fontSize: fontSize.xxs, color: colors.dim }}>{detailOf(entry)}</Text>
          </View>
          <IconAction icon={trash} label="Remove (x)" danger onpress={() => onremove(entry)} />
        </View>
      {/if}
    {/snippet}
  </List>
{/if}
