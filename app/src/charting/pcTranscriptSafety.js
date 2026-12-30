// Minute:second and hour:minute:second searches are relative to the original
// recording. A displayed time is rounded down, so match that entire second.
export function timeOrTextMatch(row, query) {
  const q = query.trim();
  if (!q) return true;
  const hit = /^(?:(\d{1,2}):([0-5]\d)|(\d{1,4})):([0-5]\d)$/.exec(q);
  if (!hit) return row.text.includes(q);
  const sec = (Number(hit[1] || 0) * 60 + Number(hit[2] || hit[3])) * 60 + Number(hit[4]);
  return row.startMs < (sec + 1) * 1000 && row.endMs > sec * 1000;
}

// Presentation never mutates a worker result. An implausible replacement
// stays available as an alternative to inspect, not as a suggested quote.
const fold = text => (text ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const filler = /^(?:(?:한국어상담|시스템|system|assistant|user|자막제공))+$/u;
export function visibleCaption(row, previous = null) {
  const text = fold(row.text);
  const flags = row.reviewFlags ?? [];
  const prior = fold(row.originalDraft);
  const conflict = flags.includes('low-agreement') && text.length >= 12
    && text.length > 2 * prior.length && prior.length <= 10;
  const nonsense = filler.test(text) || /(.{3,})\1{2,}/u.test(text);
  const split = flags.includes('forced-cut') || (previous?.reviewFlags?.includes('forced-cut')
    && previous.endMs <= row.startMs && row.startMs - previous.endMs < 500);
  const hold = nonsense || row.final && (conflict || row.refinementFailed || row.mixedSpeakers || split);
  if (!hold) {
    if (!row.final || row.calibration) return row;
    const watch = [];
    if (row.speaker === 'unknown') watch.push('speaker');
    if (row.speaker !== 'staff' && !flags.includes('meaning-change') && /쪽|좌측|우측|왼|오른|(?:안|못)\s|지\s*(?:마|못|않)|없었|아니[고에라]|\d+\s*(?:분|초|일|달|시|점|회|번)/u.test([row.text,row.originalDraft].join(' ')))
      watch.push('check-details');
    return watch.length ? {...row,needsReview:true,reviewFlags:[...flags,...watch]} : row;
  }
  return { ...row, text:'', speaker:'unknown', needsReview:true,
    alternative:nonsense ? undefined : row.text, held:true,
    reviewFlags:[...flags,nonsense ? 'placeholder' : split ? 'split-meaning' : 'manual-transcript'] };
}
