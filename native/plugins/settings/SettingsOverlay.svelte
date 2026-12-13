<!--
  The settings page as the `overlay` slot draws it: a card over a dimmed window with the plugins
  of the profile on the left and the selected plugin's form on the right. Everything it shows
  comes from the `settings` service, which builds the forms from the schemas the plugins declare.
-->
<script lang="ts">
  import { window } from "@neoworks/svelte-gpui";
  import { Button, Icon, Overlay, Text, View } from "@neoworks/svelte-gpui/ui";
  import x from "@phosphor-icons/core/regular/x.svg";
  import type { SettingsEntry, SettingsService } from "../../kernel/settings";
  import { colors, fontSize, radius } from "../theme/tokens";
  import PluginForm from "./PluginForm.svelte";
  import PluginList from "./PluginList.svelte";
  import type { SettingsViewState } from "./state";

  interface Props {
    view: SettingsViewState;
    settings: SettingsService;
  }

  let { view, settings }: Props = $props();

  const entries = $derived(settings.entries());
  const selected = $derived(selectedEntry(entries, view.selectedRowId()));

  /** The row to show: the one chosen, else the first with settings, else the first row. */
  function selectedEntry(rows: SettingsEntry[], chosenId: string | null): SettingsEntry | undefined {
    const chosen = rows.find((entry) => entry.rowId === chosenId);
    if (chosen) {
      return chosen;
    }
    const withSettings = rows.find((entry) => entry.schema !== undefined);
    if (withSettings) {
      return withSettings;
    }
    return rows[0];
  }

  /**
   * Takes a press on the card so it stops there. Without it, a press on something that has no
   * press handler of its own, such as a text field, reaches the scrim and closes the page.
   */
  function keepOpen(): void {}

  /**
   * Takes a button going down anywhere on the page so it stops at the scrim. The panes below
   * focus themselves on `down`, and the agent pane then pulls the keyboard into its composer,
   * away from the field that was clicked.
   */
  function keepFromPanes(): void {}

  /** Enables or disables a row; a refusal is already in the log, so the switch just stays put. */
  function enable(rowId: string, enabled: boolean): void {
    void settings.setEnabled(rowId, enabled).catch(() => undefined);
  }
</script>

{#if view.isOpen()}
  <!-- An overlay over the whole window, because only an overlay keeps the pointer from what is
       below it: under a plain view the editor still hovers, scrolls and shows its text cursor. -->
  <Overlay at={[0, 0]} flip={false} shift={false} margin={0} style={{ width: window.size.width, height: window.size.height }}>
    <View
      style={{ size: "full", align: "center", justify: "center", background: colors.scrim, cursor: "default" }}
      onpress={() => view.close()}
      ondown={keepFromPanes}
    >
      <View
        style={{
          cursor: "default",
          width: 940,
          maxWidth: "94%",
          height: 600,
          maxHeight: "92%",
          radius: 12,
          overflow: "hidden",
          background: colors.surface,
          borderWidth: 1,
          borderColor: colors.line,
          color: colors.text,
          shadow: { y: 24, blur: 64, color: "#000000aa" },
        }}
        onpress={keepOpen}
      >
        <View style={{ direction: "row", align: "center", height: 44, shrink: 0, paddingX: 16, borderBottomWidth: 1, borderColor: colors.line }}>
          <Text style={{ flex: 1, fontSize: fontSize.sm, fontWeight: "semibold", color: colors.text }}>Settings</Text>
          <Button
            style={{ size: 26, align: "center", justify: "center", radius: radius.md, color: colors.dim }}
            hover={{ background: colors.hover, color: colors.text }}
            onpress={() => view.close()}
          >
            <Icon svg={x} size={14} />
          </Button>
        </View>
        <View style={{ flex: 1, minHeight: 0, direction: "row" }}>
          {#if selected}
            <PluginList {entries} selectedRowId={selected.rowId} onselect={(rowId) => view.select(rowId)} onenable={enable} />
            {#key selected.rowId}
              <PluginForm entry={selected} {settings} />
            {/key}
          {/if}
        </View>
      </View>
    </View>
  </Overlay>
{/if}
