// Whether a modal is open over the window. A pane that hands the keyboard to its own element
// whenever its state changes, as the editor does, must wait while one is: otherwise the first
// change after the modal opened takes the keys from the modal's field. A field outside a modal
// that needs the same, such as the explorer's name field, holds it while it has the keyboard.

import { createChangeSignal } from "../../kernel/reactive";

const changes = createChangeSignal();
let openCount = 0;

/** Counts a modal as open until the returned function is called. */
export function holdModal(): () => void {
  openCount += 1;
  changes.notify();
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    openCount -= 1;
    changes.notify();
  };
}

/** Whether any modal is open. Reactive. */
export function isModalOpen(): boolean {
  changes.track();
  return openCount > 0;
}
