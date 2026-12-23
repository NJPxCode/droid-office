import { MAX_SELECTION_ROWS, MAX_SELECTION_TEXT } from "./selection-range.js";
import { markSelectionChanged, selectionMayExist } from "./selection-state.js";
import { readHistoryText } from "./text-capture.js";
/** Expand partial graphemes and remove layout-only wide-glyph spacer heads. */
function selectedText(content, start, end) {
    const parts = [];
    let cursor = start;
    for (const cell of content.specialCells) {
        if (cell.end <= start)
            continue;
        if (cell.start >= end)
            break;
        if (cursor < cell.start)
            parts.push(content.text.slice(cursor, cell.start));
        if (!cell.omit)
            parts.push(content.text.slice(cell.start, cell.end));
        cursor = cell.end;
    }
    if (cursor < end)
        parts.push(content.text.slice(cursor, end));
    return parts.join("");
}
function lineBreak(wrapsToNext, continuesPrevious) {
    return wrapsToNext && continuesPrevious ? "" : "\n";
}
/**
 * Extract only a selection wholly owned by this terminal. Work against the
 * painted snapshot: core state can already be ahead of the visible frame.
 * When a core still matches that snapshot, it fills retained rows between two
 * mounted endpoints without mounting more history. Unknown/missing rows,
 * multiple ranges, and selections outside the terminal stay with the browser
 * rather than silently exporting incomplete history.
 */
export function getSelectionText(terminal, rows, core) {
    markSelectionChanged(terminal.ownerDocument);
    return readSelection(terminal, rows, core)?.text ?? null;
}
/**
 * The browser range this terminal owns: one non-collapsed range wholly inside
 * it, and not an input control's own selection.
 */
function ownedRange(terminal) {
    if (!selectionMayExist(terminal.ownerDocument))
        return null;
    const selection = terminal.ownerDocument.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1)
        return null;
    const range = selection.getRangeAt(0);
    if (!terminal.contains(range.startContainer) ||
        !terminal.contains(range.endContainer))
        return null;
    const active = terminal.ownerDocument.activeElement;
    // Input controls have a separate selection that need not clear DOM ranges.
    if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) {
        const input = active;
        if (input.selectionStart !== input.selectionEnd)
            return null;
    }
    return range;
}
/** Whether the browser holds a non-collapsed selection this terminal owns. */
export function ownsNativeSelection(terminal) {
    // A programmatic selection need not have fired `selectionchange` yet, so a
    // cached empty answer would hide text `getSelectionText()` already reads.
    // Invalidate here rather than in `ownedRange`, whose per-frame callers rely
    // on that cache.
    markSelectionChanged(terminal.ownerDocument);
    return ownedRange(terminal) !== null;
}
export function readSelection(terminal, rows, core) {
    const range = ownedRange(terminal);
    const selection = terminal.ownerDocument.getSelection();
    if (!range || !selection)
        return null;
    const parts = [];
    let first;
    let last;
    let previous;
    let usedHistory = false;
    let historyLength = 0;
    for (const current of rows) {
        const { element, content } = current;
        if (!range.intersectsNode(element))
            continue;
        const selected = terminal.ownerDocument.createRange();
        selected.selectNodeContents(element);
        if (element.contains(range.startContainer))
            selected.setStart(range.startContainer, range.startOffset);
        if (element.contains(range.endContainer))
            selected.setEnd(range.endContainer, range.endOffset);
        const before = terminal.ownerDocument.createRange();
        before.selectNodeContents(element);
        before.setEnd(selected.startContainer, selected.startOffset);
        const start = before.toString().length;
        const end = start + selected.toString().length;
        // A host modifying terminal-owned text makes the saved offsets invalid.
        if (element.textContent !== content.text)
            return null;
        first ?? (first = { row: current, offset: start });
        last = {
            row: current,
            offset: end === content.text.length && !content.metadata?.wrapsToNext
                ? Math.max(start, content.text.replace(/ +$/, "").length)
                : end,
        };
        if (previous) {
            let wrapsToNext = previous.content.metadata?.wrapsToNext;
            if (current.row !== previous.row + 1) {
                // Rows between the mounted endpoints are not in the DOM, so read them
                // from the core, which also supplies the wrap flags on either side.
                if (!core ||
                    !first ||
                    !first.row.element.contains(range.startContainer) ||
                    current.row - first.row.row >= MAX_SELECTION_ROWS)
                    return null;
                const gap = readHistoryText(core, previous.row + 1, current.row, MAX_SELECTION_TEXT - historyLength);
                if (!gap)
                    return null;
                parts.push(lineBreak(wrapsToNext, gap.continuesPrevious), gap.text);
                wrapsToNext = gap.wrapsToNext;
                historyLength += gap.text.length;
                usedHistory = true;
            }
            parts.push(lineBreak(wrapsToNext, content.metadata?.continuesPrevious));
        }
        let text = start === end ? "" : selectedText(content, start, end);
        if (end === content.text.length && !content.metadata?.wrapsToNext)
            text = text.replace(/ +$/, "");
        parts.push(text);
        previous = current;
    }
    if (!first || !last)
        return null;
    const text = parts.join("");
    // Keep history fills within the same limits as a mounted selection.
    if (usedHistory &&
        (!last.row.element.contains(range.endContainer) ||
            last.row.row - first.row.row >= MAX_SELECTION_ROWS ||
            text.length > MAX_SELECTION_TEXT))
        return null;
    return {
        text,
        first,
        last,
        backward: selection.anchorNode !== range.startContainer ||
            selection.anchorOffset !== range.startOffset,
    };
}
/** Anchor an edge to an included cell, so an end at a wrap follows that cell. */
export function cellAtOffset(content, offset, end) {
    let delta = 0;
    for (const cell of content.specialCells) {
        if ((offset >= cell.start && offset < cell.end && !end) ||
            (offset > cell.start && offset <= cell.end && end)) {
            return { col: cell.col, after: end };
        }
        if (cell.end <= offset)
            delta += cell.width - (cell.end - cell.start);
    }
    const after = offset > 0 && (end || offset === content.text.length);
    return { col: offset + delta - (after ? 1 : 0), after };
}
export function offsetAtCell(content, col, after) {
    let delta = 0;
    for (const cell of content.specialCells) {
        if (col >= cell.col && col < cell.col + cell.width)
            return after ? cell.end : cell.start;
        if (cell.col < col)
            delta += cell.end - cell.start - cell.width;
    }
    return col + delta + (after ? 1 : 0);
}
export function textPoint(element, offset) {
    const walker = element.ownerDocument.createTreeWalker(element, 4 /* SHOW_TEXT */);
    let node;
    while ((node = walker.nextNode())) {
        const length = node.textContent?.length ?? 0;
        if (offset <= length)
            return [node, offset];
        offset -= length;
    }
    return null;
}
//# sourceMappingURL=selection.js.map