<!-- The header's right end, wired to open preferences when some plugin provides them. -->
<script lang="ts">
  import { useKernel } from "../../kernel/kernel";
  import type { RunningBuild } from "./build";
  import WindowControls from "./WindowControls.svelte";

  let { versionLabel, build }: { versionLabel: string; build: RunningBuild } = $props();

  const kernel = useKernel();
  const shownLabel = $derived.by(() => {
    if (versionLabel !== "") {
      return versionLabel;
    }
    return build.label();
  });

  /** Runs the preferences command if there is one. */
  function openPreferences(): void {
    if (kernel.commands.canRun("view.preferences")) {
      void kernel.commands.run("view.preferences");
    }
  }
</script>

<WindowControls versionLabel={shownLabel} onsettings={openPreferences} />
