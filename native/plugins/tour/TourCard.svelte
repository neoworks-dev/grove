<!--
  The card of the stop a tour is at, drawn over the room the editor keeps above the stop's lines:
  where the tour is, what is worth knowing about the lines, and the buttons to go back, go on and
  end it. Going on from the last stop ends the tour.
-->
<script lang="ts">
  import { Button, Text, View } from "@neoworks/svelte-gpui/ui";
  import { EDITOR_LINE_HEIGHT } from "../review-comments/model";
  import { colors, fontSize, radius } from "../theme/tokens";
  import { TOUR_BLOCK_KEY, explanationLines, stopHeading, stopPlace } from "./model";
  import type { TourService } from "./service";

  interface Props {
    tour: TourService;
    /** Where the editor says its keyed blocks are, in pixels from the top left of the editor. */
    places: {
      textLeft: number;
      blocks: { key: string; top: number; height: number }[];
    };
    /** Space kept free at the right edge, for the minimap. */
    rightInset: number;
  }

  let { tour, places, rightInset }: Props = $props();

  const view = $derived(tour.view());
  const place = $derived(places.blocks.find((block) => block.key === TOUR_BLOCK_KEY));

  /** The height of the card's header row; the card's border takes the rest of a row. */
  const ROW = EDITOR_LINE_HEIGHT - 2;

  const textButton = { height: ROW - 2, paddingX: 8, align: "center", radius: radius.sm, color: colors.dim, fontSize: fontSize.xxs } as const;
  const primaryButton = { height: ROW - 2, paddingX: 10, align: "center", radius: radius.sm, fontSize: fontSize.xxs, fontWeight: "bold", background: colors.accent, color: colors.inverse } as const;

  /** The label of the button that goes on: Finish at the last stop. */
  function nextLabel(index: number, total: number): string {
    if (index + 1 >= total) {
      return "Finish";
    }
    return "Next";
  }
</script>

{#if view !== null && place !== undefined}
  {@const stop = view.tour.stops[view.index]}
  <View
    style={{
      position: "absolute",
      top: place.top,
      left: places.textLeft,
      right: rightInset,
      height: place.height,
      paddingX: 8,
      background: colors.elevated,
      borderWidth: 1,
      borderColor: colors.accent,
      radius: radius.md,
      overflow: "hidden",
    }}
  >
    <View style={{ direction: "row", align: "center", gap: 8, height: ROW }}>
      <Text style={{ fontSize: fontSize.xs, fontWeight: "bold", color: colors.text, flex: 1, truncate: true }}>{stopHeading(view.tour, view.index)}</Text>
      <Text style={{ fontSize: fontSize.xxs, color: colors.dim, fontFamily: "mono", shrink: 0 }}>{stopPlace(stop)}</Text>
    </View>
    {#each explanationLines(stop) as line}
      <Text style={{ height: EDITOR_LINE_HEIGHT, lineHeight: EDITOR_LINE_HEIGHT, fontSize: fontSize.sm, color: colors.text, truncate: true }}>{line}</Text>
    {/each}
    <View style={{ direction: "row", align: "center", gap: 8, height: EDITOR_LINE_HEIGHT }}>
      <Button style={textButton} hover={{ background: colors.hover, color: colors.text }} disabled={view.index === 0} onpress={() => void tour.previous()}>
        <Text>Back</Text>
      </Button>
      <Button style={primaryButton} onpress={() => void tour.next()}>
        <Text>{nextLabel(view.index, view.tour.stops.length)}</Text>
      </Button>
      <Button style={textButton} hover={{ background: colors.hover, color: colors.text }} onpress={() => void tour.end()}>
        <Text>End tour</Text>
      </Button>
      {#if view.problem !== ""}
        <Text style={{ fontSize: fontSize.xxs, color: colors.red, flex: 1, truncate: true }}>{view.problem}</Text>
      {/if}
    </View>
  </View>
{/if}
