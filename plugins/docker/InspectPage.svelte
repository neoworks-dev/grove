<!--
  The details of a container, image, volume or network. The values of environment variables are
  hidden until asked for, one at a time, since they often hold secrets.
-->
<script lang="ts">
  import { Scroll, Text, View } from "@neoworks/svelte-gpui/ui";
  import eye from "@phosphor-icons/core/regular/eye.svg";
  import eyeSlash from "@phosphor-icons/core/regular/eye-slash.svg";
  import { colors, fontSize } from "../theme/tokens";
  import IconAction from "./IconAction.svelte";
  import type { Inspect } from "./inspect";

  interface Props {
    inspect: Inspect;
    revealed: ReadonlySet<string>;
    narrow: boolean;
    onreveal: (name: string) => void;
  }

  let { inspect, revealed, narrow, onreveal }: Props = $props();

  const HIDDEN = "••••••";

  const labelWidth = $derived.by(() => {
    if (narrow) {
      return 100;
    }
    return 160;
  });

  /** A variable's value, or dots while it is not shown. */
  function shownValue(name: string, value: string): string {
    if (revealed.has(name)) {
      return value;
    }
    return HIDDEN;
  }

  /** What the eye on a variable's row does. */
  function revealLabel(name: string): string {
    if (revealed.has(name)) {
      return "Hide the value";
    }
    return "Show the value";
  }

  /** The eye on a variable's row. */
  function revealIcon(name: string): string {
    if (revealed.has(name)) {
      return eyeSlash;
    }
    return eye;
  }
</script>

<Scroll style={{ flex: 1, minHeight: 0 }}>
  <View style={{ padding: 12, gap: 16, selectable: true }}>
    {#each inspect.sections as section (section.title)}
      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: fontSize.xs, fontWeight: "bold", color: colors.muted }}>{section.title}</Text>
        {#each section.rows as row, index (index)}
          <View style={{ direction: "row", gap: 8 }}>
            <Text style={{ width: labelWidth, shrink: 0, overflowWrap: "anywhere", fontSize: fontSize.xs, color: colors.dim }}>{row.label}</Text>
            <Text style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere", fontFamily: "mono", fontSize: fontSize.xs, color: colors.text }}>{row.value}</Text>
          </View>
        {/each}
      </View>
    {/each}
    {#if inspect.environment.length > 0}
      <View style={{ gap: 2 }}>
        <Text style={{ fontSize: fontSize.xs, fontWeight: "bold", color: colors.muted }}>Environment</Text>
        {#each inspect.environment as variable (variable.name)}
          <View style={{ direction: "row", align: "center", gap: 8, minHeight: 24 }}>
            <Text style={{ width: labelWidth, shrink: 0, overflowWrap: "anywhere", fontFamily: "mono", fontSize: fontSize.xs, color: colors.dim }}>{variable.name}</Text>
            <Text style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere", fontFamily: "mono", fontSize: fontSize.xs, color: colors.text }}>
              {shownValue(variable.name, variable.value)}
            </Text>
            <IconAction
              icon={revealIcon(variable.name)}
              label={revealLabel(variable.name)}
              onpress={() => onreveal(variable.name)}
            />
          </View>
        {/each}
      </View>
    {/if}
  </View>
</Scroll>
