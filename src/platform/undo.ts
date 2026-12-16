// After Effects on macOS hands Command-Z to the panel, but nothing in the panel undoes the typing in its text boxes. On a layout such as
// Hebrew the key types another letter, and only its keyCode still says Z, as macOS menus read it.
export function undoInTextBoxes(e: KeyboardEvent): void {
  if (!e.metaKey || (e.key.toLowerCase() !== 'z' && e.keyCode !== 90) || !(e.target as Element | null)?.matches?.('input, textarea')) return;
  e.preventDefault();
  document.execCommand(e.shiftKey ? 'redo' : 'undo');
}
