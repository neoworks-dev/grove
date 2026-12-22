// The choices of the editor font setting: the font the host bundles, then the monospace families
// installed on the system. The editor plugin asks the host for those (`monospace_fonts`,
// src/fonts.rs) and hands them over with `setInstalledFonts`, which keeps this module free of the
// host so the theme plugin runs under `bun test`. The list arrives after start-up, so it is
// reactive: the settings page shows only the bundled font until it is known.

import type { EnumOption } from "../../kernel/settings/schema";
import { createChangeSignal } from "../../kernel/reactive";
import { EDITOR_FONT_FAMILY } from "./editorTheme";

let installed: string[] = [];
const changes = createChangeSignal();

/** The editor font choices: the bundled font first, then the installed monospace families. Reactive. */
export function editorFontOptions(): EnumOption[] {
  changes.track();
  const options: EnumOption[] = [{ value: EDITOR_FONT_FAMILY, label: "JetBrains Mono (bundled)" }];
  for (const family of installed) {
    if (family !== EDITOR_FONT_FAMILY) {
      options.push({ value: family, label: family });
    }
  }
  return options;
}

/** Sets the installed monospace families the setting offers beside the bundled font. */
export function setInstalledFonts(families: string[]): void {
  installed = families;
  changes.notify();
}
