<!-- The Grove mark at the header's left end, inverted in a nightly. -->
<script lang="ts">
  import { Image } from "@neoworks/svelte-gpui/ui";
  import type { RunningBuild } from "./build";

  let { build }: { build: RunningBuild } = $props();
</script>

<Image src={build.logo()} fit="contain" style={{ width: 18, height: 18, marginLeft: 4, shrink: 0, radius: 4 }} />
