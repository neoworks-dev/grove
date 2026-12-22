// The theme plugins. `theme` provides the service and the settings that choose the theme, the
// accent and the editor font, all live. `core-themes` registers Grove's two palettes, so a profile can drop
// them and keep the service. `theme-picker` adds the `theme.select` command, which lists the
// themes in the palette and writes the choice into the profile.

import type { Context } from "@neoworks/extension-system";
import { defineSettings, setting } from "../../kernel/settings";
import { EDITOR_FONT_FAMILY, EDITOR_FONT_SIZE, setEditorFont } from "./editorTheme";
import { editorFontOptions } from "./fonts";
import { CORE_THEMES, DEFAULT_THEME_ID } from "./palette";
import { ThemeService } from "./service";

export const themeSettings = defineSettings({
  theme: setting.enum({
    label: "Color theme",
    description: "The palette the whole shell is drawn with.",
    default: DEFAULT_THEME_ID,
    options: "themes",
    live: true,
  }),
  accent: setting.color({
    label: "Accent colour",
    description: "Replaces the theme's accent, as #rrggbb. Empty keeps the theme's own.",
    default: "",
    live: true,
  }),
  editorFont: setting.enum({
    label: "Editor font",
    description: "The monospace font code is drawn in, in the editor and in diffs and previews.",
    default: EDITOR_FONT_FAMILY,
    options: "editorFonts",
    live: true,
  }),
  editorFontSize: setting.number({
    label: "Editor font size",
    description: "The size of code in the editor, in pixels.",
    default: EDITOR_FONT_SIZE,
    min: 8,
    max: 40,
    live: true,
  }),
});

type ThemeConfig = { theme: string; accent: string; editorFont: string; editorFontSize: number };

export const theme = {
  name: "theme",
  Config: themeSettings,
  inject: ["settings"],
  apply(ctx: Context, config: ThemeConfig) {
    const service = new ThemeService(ctx);
    applyConfig(service, config);
    ctx.settings.onLive((change) => applyConfig(service, change.config as ThemeConfig));
    ctx.settings.registerOptions("themes", () =>
      service.themes().map((definition) => ({ value: definition.id, label: definition.name })),
    );
    ctx.settings.registerOptions("editorFonts", editorFontOptions);
    // The editors go back to their own font when the theme plugin is unloaded.
    ctx.effect(() => () => setEditorFont(EDITOR_FONT_FAMILY, EDITOR_FONT_SIZE), "theme.editorFont.reset");
  },
};

/** Applies the theme plugin's settings: the theme, the accent and the editor font. */
function applyConfig(service: ThemeService, config: ThemeConfig): void {
  service.select(config.theme);
  service.setAccent(config.accent);
  setEditorFont(config.editorFont, config.editorFontSize);
}

export const coreThemes = {
  name: "core-themes",
  inject: ["theme"],
  apply(ctx: Context) {
    for (const definition of CORE_THEMES) {
      ctx.theme.registerTheme(definition);
    }
  },
};

export const themePicker = {
  name: "theme-picker",
  inject: ["theme", "settings", "palette", "commands", "keymap"],
  apply(ctx: Context) {
    ctx.commands.register({
      id: "theme.select",
      title: "Select color theme",
      group: "View",
      keywords: "appearance dark light",
      run: () => pickTheme(ctx),
    });
    ctx.keymap.bind({ id: "theme.select.leader", keys: "leader u C", command: "theme.select", description: "Colorscheme with preview" });
  },
};

/** Asks which theme to use in the palette and saves the answer as the theme plugin's setting. */
async function pickTheme(ctx: Context): Promise<void> {
  const items = ctx.theme.themes().map((definition) => ({
    id: definition.id,
    title: definition.name,
    detail: definition.scheme,
  }));
  const picked = await ctx.palette.pick(items, { placeholder: "Select a color theme", activeId: ctx.theme.activeId() });
  const rowId = ctx.settings.rowIdOf("theme");
  if (picked === undefined || rowId === undefined) {
    return;
  }
  await ctx.settings.set(rowId, "theme", picked.id);
}
