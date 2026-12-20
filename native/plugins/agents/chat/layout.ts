// What the item renderers share.

import { blend, type Palette } from "../palette";

/** Width of the glyph column (bullet, spinner, ✓) that results and text hang from. */
export const GUTTER = 20;

/**
 * Pixels an item takes from the chat's width before its content starts: the item's padding on both
 * sides (the large space, 16) and the glyph column.
 */
export const ITEM_INSET = GUTTER + 2 * 16;

/** Lines of a diff or code a question shows before its buttons (Ctrl-O shows all). */
export const PREVIEW_LINES = 12;

/** Where a work row's detail starts: under its label, past the icon column and the gap. */
export const DETAIL_INDENT = GUTTER + 6;

/** Lines of an edit's diff a work row shows (Ctrl-O shows all). */
export const EDIT_LINES = 20;

/** The rules under the "Worked for" row: the border at 60%. */
export function softBorder(p: Palette): string {
  return blend(p.bg, p.border, 60);
}

/** The agent's prose, and code and paths in the work rows: 85% of the text colour. */
export function proseColor(p: Palette): string {
  return blend(p.bg, p.fg, 85);
}
