export function floorShortcut(e: KeyboardEvent, floors: readonly { id: string }[], go: (floor: string) => void): boolean {
  if (e.defaultPrevented || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.isComposing) return false;
  const digit = /^(?:Digit|Numpad)([0-9])$/.exec(e.code);
  if (!digit) return false;
  const floor = floors[(Number(digit[1]) || 10) - 1];
  if (!floor) return false;
  void (e.preventDefault(), e.stopImmediatePropagation());
  if (!e.repeat) go(floor.id);
  return true;
}
