// The buffer picker's list items, made from the open documents. Pure, so a row is checked without a host.

import type { BufferInfo } from "../editor/service";
import { fileItem } from "../file-picker/items";
import type { PickerItem } from "../picker/service";

/** The item for an open file, named by its path in the project, or by its full path outside it. */
export function bufferItem(root: string | null, buffer: BufferInfo): PickerItem {
  let item: PickerItem;
  if (root !== null && buffer.path.startsWith(`${root}/`)) {
    item = fileItem(root, buffer.path.slice(root.length + 1));
  } else {
    item = { ...fileItem("", buffer.path), target: { path: buffer.path, line: 0, column: 0 } };
  }
  if (buffer.dirty) {
    item.detail = `${item.detail} (unsaved)`.trim();
  }
  return item;
}
