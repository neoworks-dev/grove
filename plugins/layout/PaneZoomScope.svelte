<!--
  Offers a pane's zoom to what is drawn in it, so content that measures itself in window pixels
  can turn that into the pane's own units.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { providePaneZoom } from "./paneZoom";

  interface Props {
    /** The zoom the content is drawn under. */
    zoom: number;
    children: Snippet;
  }

  let { zoom, children }: Props = $props();

  providePaneZoom({
    get zoom() {
      return zoom;
    },
  });
</script>

{@render children()}
