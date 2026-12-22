<!--
  The language servers in the status bar, each with a dot that says how it is doing. One server is
  one entry; several are one "N language servers" entry whose dot is the one that asks most for
  attention, with the servers in a dropdown above it. A server that is down can be pressed to start
  it again, and one that is not installed to install it. Nothing shows while no server runs, as in a
  folder of files none serves.
-->
<script lang="ts">
  import { Button, Icon, Popover, Text, View } from "@neoworks/svelte-gpui/ui";
  import caretUp from "@phosphor-icons/core/regular/caret-up.svg";
  import { colors, overlayPanel, radius } from "../theme/tokens";
  import type { LspService } from "./service";
  import { combinedTone, serversLabel, type StatusEntry, type StatusTone } from "./servers";

  let { service }: { service: LspService } = $props();

  const entries = $derived(service.entries());
  let open = $state(false);

  /** The colour of a status dot. */
  function toneColor(tone: StatusTone): string {
    if (tone === "good") {
      return colors.green;
    }
    if (tone === "busy") {
      return colors.amber;
    }
    if (tone === "bad") {
      return colors.red;
    }
    return colors.dim;
  }

  /** Does what pressing a server's entry offers: installing it, or starting it again. */
  function press(entry: StatusEntry): void {
    if (entry.action === "install") {
      void service.install(entry.id);
    } else if (entry.action === "restart") {
      void service.restart(entry.id);
    }
  }
</script>

{#snippet dot(tone: StatusTone)}
  <View style={{ width: 7, height: 7, radius: 4, background: toneColor(tone) }} />
{/snippet}

{#snippet serverButton(entry: StatusEntry)}
  <Button
    style={{ paddingX: 4, radius: radius.sm, transition: 120, direction: "row", align: "center", gap: 5 }}
    hover={{ background: colors.hover, color: colors.text }}
    onpress={() => press(entry)}
  >
    {@render dot(entry.tone)}
    <Text style={{ nowrap: true }}>{entry.text}</Text>
  </Button>
{/snippet}

{#if entries.length === 1}
  {@render serverButton(entries[0])}
{:else if entries.length > 1}
  <Popover bind:open side="top" align="end" offset={6} focusPanel={false} style={overlayPanel}>
    {#snippet trigger({ toggle })}
      <Button
        style={{ paddingX: 4, radius: radius.sm, transition: 120, direction: "row", align: "center", gap: 5, background: open ? colors.hover : "transparent" }}
        hover={{ background: colors.hover, color: colors.text }}
        onpress={toggle}
      >
        {@render dot(combinedTone(entries))}
        <Text style={{ nowrap: true }}>{serversLabel(entries.length)}</Text>
        <Icon svg={caretUp} size={10} />
      </Button>
    {/snippet}
    {#snippet children()}
      <View style={{ gap: 2, padding: 4 }}>
        {#each entries as entry (entry.id)}
          {@render serverButton(entry)}
        {/each}
      </View>
    {/snippet}
  </Popover>
{/if}
