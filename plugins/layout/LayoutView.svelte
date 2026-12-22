<!--
  The main area: the layout service's split tree, with each pane showing the `main` slot's entry
  for its pane type. A pane's title and icon come from that entry's props. Pressing inside a pane
  focuses it, and a pane can be closed while it is not the only one.
-->
<script lang="ts">
  import { Text, View } from "@neoworks/svelte-gpui/ui";
  import { useKernel } from "../../kernel/kernel";
  import Slot from "../../kernel/slots/Slot.svelte";
  import type { SlotEntry } from "../../kernel/slots/registry";
  import { colors, fontSize } from "../theme/tokens";
  import PaneLeaf from "./PaneLeaf.svelte";
  import PaneZoomScope from "./PaneZoomScope.svelte";
  import SplitTree from "./SplitTree.svelte";
  import type { LayoutService } from "./service";

  let { layout }: { layout: LayoutService } = $props();

  const kernel = useKernel();

  /** The `main` entry that draws a pane type, if a plugin registered one. */
  function entryFor(paneTypeId: string): SlotEntry | undefined {
    return kernel.slots.entries("main").find((entry) => entry.key === paneTypeId);
  }

  /**
   * The title a pane type's entry gives it, or the type's name while there is no entry. An entry
   * may give a function of the pane's id instead of a string, for a title that follows what that
   * pane shows, such as the session an agent pane has open.
   */
  function titleFor(paneTypeId: string, leafId: string): string {
    const props = entryFor(paneTypeId)?.props;
    if (props && typeof props.title === "function") {
      return props.title(leafId);
    }
    if (props && typeof props.title === "string") {
      return props.title;
    }
    return paneTypeId;
  }

  /** The icon a pane type's entry gives it, if any. */
  function iconFor(paneTypeId: string): string | undefined {
    const props = entryFor(paneTypeId)?.props;
    if (props && typeof props.icon === "string") {
      return props.icon;
    }
    return undefined;
  }

  /** Whether a pane type wants the header; its entry says `header: false` to go without. */
  function headerFor(paneTypeId: string): boolean {
    const props = entryFor(paneTypeId)?.props;
    if (props && props.header === false) {
      return false;
    }
    return true;
  }

  /**
   * The `zoom` style a pane's content is drawn under. A pane type whose entry says `ownZoom: true`,
   * as the editor and the terminal do, draws text at a size of its own that a zoom style would not
   * reach, so it reads `layout.zoomOf` itself and gets none here.
   */
  function contentZoomFor(paneTypeId: string, leafId: string): number {
    const props = entryFor(paneTypeId)?.props;
    if (props && props.ownZoom === true) {
      return 1;
    }
    return layout.zoomOf(leafId);
  }

  /** The close handler for a pane: none while it is the only one, so the last pane has no button. */
  function closeHandlerFor(leafId: string): (() => void) | undefined {
    if (layout.leafCount() <= 1) {
      return undefined;
    }
    return () => layout.closeLeaf(leafId);
  }
</script>

<View style={{ flex: 1, minHeight: 0, direction: "row" }}>
  <SplitTree node={layout.root} host={layout}>
    {#snippet leaf(node)}
      <PaneLeaf
        leafId={node.id}
        title={titleFor(node.paneTypeId, node.id)}
        icon={iconFor(node.paneTypeId)}
        header={headerFor(node.paneTypeId)}
        active={layout.focusedLeafId === node.id}
        onclose={closeHandlerFor(node.id)}
        ondroppane={(draggedLeafId, zone) => layout.dropPane(draggedLeafId, node.id, zone)}
      >
        <View style={{ flex: 1, minHeight: 0, zoom: contentZoomFor(node.paneTypeId, node.id) }} ondown={() => layout.focus(node.id)}>
          {#if entryFor(node.paneTypeId)}
            <PaneZoomScope zoom={contentZoomFor(node.paneTypeId, node.id)}>
              <Slot name="main" key={node.paneTypeId} props={{ leafId: node.id }} />
            </PaneZoomScope>
          {:else}
            <Text style={{ padding: 12, fontSize: fontSize.xs, color: colors.dim }}>No plugin shows "{node.paneTypeId}" panes.</Text>
          {/if}
        </View>
      </PaneLeaf>
    {/snippet}
  </SplitTree>
</View>
