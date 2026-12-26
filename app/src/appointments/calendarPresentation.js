// Display calculations only. Never alter booking times or stored operating rules.
export function appointmentDurationLabel(minutes) {
  if (!Number.isSafeInteger(minutes) || minutes < 0) return '시간 확인 필요';
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return hours ? `${hours}시간${rest ? ` ${rest}분` : ''}` : `${rest}분`;
}

export function visibleMonthDays(days, month) {
  const last = days.findLastIndex(date => date.slice(0, 7) === month);
  return days.slice(0, Math.ceil((last + 1) / 7) * 7);
}

export function appointmentLanes(items) {
  const sorted = items.map(item => ({ ...item })).sort((a, b) => a.start - b.start || a.end - b.end);
  let cluster = [], ends = [], clusterEnd = -1;
  const finish = () => cluster.forEach(item => { item.lanes = ends.length; });
  for (const item of sorted) {
    if (item.start >= clusterEnd) { finish(); cluster = []; ends = []; }
    let lane = ends.findIndex(end => end <= item.start);
    if (lane < 0) lane = ends.length;
    ends[lane] = item.end; item.lane = lane; cluster.push(item);
    clusterEnd = Math.max(...ends);
  }
  finish();
  return sorted;
}
