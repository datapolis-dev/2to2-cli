// The checklist `doctor` prints: a title, then one line per item marked ok, missing, unknown or info (for the record,
// e.g. a provider that is not installed), with the fix (and any note) under it.

const MARKS = { ok: '[ok]     ', missing: '[missing]', unknown: '[?]      ', info: '[-]      ' };
const DETAIL_INDENT = ' '.repeat(12);

/** Items are `{ state: 'ok' | 'missing' | 'unknown' | 'info', text, fix?, note? }`. */
export function formatItems(items) {
  return items.flatMap(item => [
    `  ${MARKS[item.state]} ${item.text}`,
    ...(item.fix ? [`${DETAIL_INDENT}${item.fix}`] : []),
    ...(item.note ? [`${DETAIL_INDENT}${item.note}`] : []),
  ]);
}

/** Ready when nothing is missing; an item that could not be checked does not count against it. */
export function isReady(items) {
  return items.every(item => item.state !== 'missing');
}

export const READY_LINE = 'Everything is in place.';

export function notReadyLine(command) {
  return `Fix what is missing, then run ${command} again.`;
}
