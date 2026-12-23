<!-- Why nothing can be shown, and what to do about it. -->
<script lang="ts">
  import { Button, Text, View } from "@neoworks/svelte-gpui/ui";
  import { colors, fontSize, radius } from "../theme/tokens";
  import type { Failure, FailureKind } from "./client";

  interface Props {
    failure: Failure;
    onretry: () => void;
  }

  let { failure, onretry }: Props = $props();

  const TITLES: Record<FailureKind, string> = {
    missing: "Docker is not installed",
    stopped: "Docker is not running",
    permission: "No permission to use Docker",
    unsupported: "This Docker host is not supported",
    failed: "Docker could not be read",
  };

  const HINTS: Record<FailureKind, string> = {
    missing: "Install Docker or Podman, then retry.",
    stopped: "Start the daemon, for example with systemctl start docker. The pane reconnects by itself.",
    permission: "Add your user to the docker group and log in again, or use a rootless daemon.",
    unsupported: "Point DOCKER_HOST or the current context at a local Unix socket.",
    failed: "",
  };
</script>

<View style={{ flex: 1, align: "center", justify: "center", gap: 8, padding: 20 }}>
  <Text style={{ fontSize: fontSize.sm, color: colors.text, textAlign: "center" }}>{TITLES[failure.kind]}</Text>
  {#if failure.message !== TITLES[failure.kind]}
    <Text style={{ fontSize: fontSize.xs, color: colors.dim, textAlign: "center", overflowWrap: "anywhere" }}>{failure.message}</Text>
  {/if}
  {#if HINTS[failure.kind] !== ""}
    <Text style={{ fontSize: fontSize.xs, color: colors.muted, textAlign: "center" }}>{HINTS[failure.kind]}</Text>
  {/if}
  <Button
    style={{ paddingX: 10, paddingY: 5, radius: radius.sm, background: colors.hover, fontSize: fontSize.xs, color: colors.text }}
    hover={{ background: colors.raised }}
    onpress={onretry}
  >
    <Text>Retry</Text>
  </Button>
</View>
