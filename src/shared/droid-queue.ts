export type DroidQueued = { text: string; cut: boolean; more: number };
export type DroidPendingGroup = 'steering' | 'queued';
export type DroidPendingItem = DroidQueued & { group: DroidPendingGroup };
export type DroidPendingSnapshot = { items: DroidPendingItem[]; moreSteering: number; moreQueued: number; reviewActive: boolean };
export const CLEAR_DROID_QUEUE = '\x18';
export const REVIEW_DROID_QUEUE = '\x12';
export const DELETE_DROID_QUEUE_ITEM = '\x04';
export const DROID_QUEUE_UP = '\x1b[A';
export const DROID_QUEUE_DOWN = '\x1b[B';
const BOX_BOTTOM = /^\s*╰─+╯\s*$/;
const BOX_TOP = /^\s*╭─+╮\s*$/;
const INPUT_ROW = /^\s*│\s?[>!]/;
const STEERING_HEADING = /^\s*Steering messages:\s*$/;
const HEADING = /^\s*Queued messages:\s*$/;
const HINT = /Ctrl\+X to clear queue/;
const REVIEW_HINT = /Enter send now(?:\s*·)?\s+Ctrl\+D delete|Esc\/Ctrl\+R exit/;
const HINT_WRAP = /^\s*(?:Ctrl\+R to modify queue|Ctrl\+G to pull top|↑↓ scroll|Enter send now|Ctrl\+D delete)(?:\s*(?:·|\s{2,})\s*(?:Ctrl\+G to pull top|Ctrl\+X to clear queue|Enter send now|Ctrl\+D delete|Esc\/Ctrl\+R exit))*\s*$/;
const BUSY_TURN = /Press ESC to stop|Ctrl\+Enter to queue/;
const MORE = /^(.*?)\s*\((\d+) more lines?\)$/;
const MORE_STEERING = /^\+(\d+) more steering items?$/;
const MORE_QUEUED = /^\+(\d+) more queued items?$/;
const REACH = 48;
function findInputBox(rows: readonly string[]): { top: number; bottom: number } | undefined {
  let bottom = -1;
  for (let i = rows.length - 1; i >= 0; i--)
    if (BOX_BOTTOM.test(rows[i])) {
      bottom = i;
      break;
    }
  if (bottom < 0) return undefined;
  let top = -1;
  for (let i = bottom - 1; i >= 0 && i >= bottom - 40; i--)
    if (BOX_TOP.test(rows[i])) {
      top = i;
      break;
    }
  return top < 0 || !rows.slice(top + 1, bottom).some((row) => INPUT_ROW.test(row)) ? undefined : { top, bottom };
}
export function readDroidQueue(rows: readonly string[]): DroidQueued[] | undefined {
  const box = findInputBox(rows);
  if (!box) return undefined;
  const { top, bottom } = box;
  let heading = -1;
  for (let i = top - 1; i >= 0 && i >= top - REACH; i--)
    if (HEADING.test(rows[i])) {
      heading = i;
      break;
    }
  if (heading < 0) return [];
  let hintEnd = -1;
  for (let i = top - 1; i > heading; i--)
    if (HINT.test(rows[i]) || REVIEW_HINT.test(rows[i])) {
      hintEnd = i;
      break;
    }
  if (hintEnd < 0) return rows.slice(heading + 1, bottom).some((row) => BUSY_TURN.test(row)) ? undefined : [];
  const busy = rows.slice(hintEnd + 1, bottom).some((row) => BUSY_TURN.test(row));
  if (!busy) return [];
  let hint = hintEnd;
  while (hint > heading + 1 && (HINT.test(rows[hint - 1]) || REVIEW_HINT.test(rows[hint - 1]) || HINT_WRAP.test(rows[hint - 1]))) hint--;
  const items: DroidQueued[] = [];
  for (let i = heading + 1; i < hint; i++) {
    let text = rows[i].trim();
    if (!text || MORE_QUEUED.test(text)) continue;
    let more = 0;
    const m = MORE.exec(text);
    if (m) void ((text = m[1]), (more = Number(m[2])));
    const cut = text.endsWith('…');
    if (cut) text = text.slice(0, -1).trimEnd();
    items.push({ text, cut, more });
  }
  return items;
}
export function readDroidPending(rows: readonly string[]): DroidPendingSnapshot | undefined {
  const box = findInputBox(rows);
  if (!box) return undefined;
  const { top, bottom } = box;
  let hintEnd = -1;
  let reviewActive = false;
  for (let i = top - 1; i >= 0 && i >= top - REACH; i--) {
    if (HINT.test(rows[i])) {
      hintEnd = i;
      break;
    }
    if (REVIEW_HINT.test(rows[i])) {
      void ((hintEnd = i), (reviewActive = true));
      break;
    }
  }
  if (hintEnd < 0) {
    let heading = -1;
    for (let i = top - 1; i >= 0 && i >= top - REACH; i--)
      if (STEERING_HEADING.test(rows[i]) || HEADING.test(rows[i])) {
        heading = i;
        break;
      }
    return heading >= 0 && rows.slice(heading + 1, bottom).some((row) => BUSY_TURN.test(row)) ? undefined : { items: [], moreSteering: 0, moreQueued: 0, reviewActive: false };
  }
  const busy = rows.slice(hintEnd + 1, bottom).some((row) => BUSY_TURN.test(row));
  if (!busy) return { items: [], moreSteering: 0, moreQueued: 0, reviewActive: false };
  let hint = hintEnd;
  while (hint > 0 && hint - 1 >= top - REACH && (HINT.test(rows[hint - 1]) || REVIEW_HINT.test(rows[hint - 1]) || HINT_WRAP.test(rows[hint - 1]))) hint--;
  let start = -1;
  for (let i = hint - 1; i >= 0 && i >= top - REACH; i--) if (STEERING_HEADING.test(rows[i]) || HEADING.test(rows[i])) start = i;
  if (start < 0) return { items: [], moreSteering: 0, moreQueued: 0, reviewActive: false };
  const items: DroidPendingItem[] = [];
  let group: DroidPendingGroup = STEERING_HEADING.test(rows[start]) ? 'steering' : 'queued';
  let moreSteering = 0;
  let moreQueued = 0;
  for (let i = start; i < hint; i++) {
    if (STEERING_HEADING.test(rows[i])) {
      group = 'steering';
      continue;
    }
    if (HEADING.test(rows[i])) {
      group = 'queued';
      continue;
    }
    let text = rows[i].trim();
    if (!text) continue;
    const ms = MORE_STEERING.exec(text);
    if (ms) {
      moreSteering = Number(ms[1]);
      continue;
    }
    const mq = MORE_QUEUED.exec(text);
    if (mq) {
      moreQueued = Number(mq[1]);
      continue;
    }
    let more = 0;
    const m = MORE.exec(text);
    if (m) void ((text = m[1]), (more = Number(m[2])));
    const cut = text.endsWith('…');
    if (cut) text = text.slice(0, -1).trimEnd();
    items.push({ group, text, cut, more });
  }
  return { items, moreSteering, moreQueued, reviewActive };
}
const words = (s: string) => s.replace(/\s+/g, ' ').trim();
export function showsAs(item: DroidQueued, text: string): boolean {
  const first = words(text.split('\n').find((line) => line.trim()) ?? '');
  const shown = words(item.text);
  return !shown ? !first : item.cut ? first.startsWith(shown) : first === shown;
}
