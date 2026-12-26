const pointDistance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const cross = (a, b) => a.x * b.y - a.y * b.x;
const subtract = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
function pointSegmentDistance(point, start, end) {
  const delta = subtract(end, start), length = delta.x ** 2 + delta.y ** 2;
  const position = length ? Math.max(0, Math.min(1, ((point.x - start.x) * delta.x + (point.y - start.y) * delta.y) / length)) : 0;
  return pointDistance(point, { x: start.x + position * delta.x, y: start.y + position * delta.y });
}
function segmentDistance(a, b, c, d) {
  const first = subtract(b, a), second = subtract(d, c), offset = subtract(c, a), divisor = cross(first, second);
  if (Math.abs(divisor) > 1e-9) {
    const t = cross(offset, second) / divisor, u = cross(offset, first) / divisor;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0;
  }
  return Math.min(pointSegmentDistance(a, c, d), pointSegmentDistance(b, c, d), pointSegmentDistance(c, a, b), pointSegmentDistance(d, a, b));
}
export function annotationArrowHead(start, end, lineWidth) {
  const angle = Math.atan2(end.y - start.y, end.x - start.x), head = 9 + lineWidth;
  return [end, { x: end.x - head * Math.cos(angle - Math.PI / 6), y: end.y - head * Math.sin(angle - Math.PI / 6) },
    { x: end.x - head * Math.cos(angle + Math.PI / 6), y: end.y - head * Math.sin(angle + Math.PI / 6) }];
}
export function annotationTextBox(annotation, { width, height }, measureText) {
  const lines = (annotation.text || '메모').split('\n').flatMap(value => value.trim().split(/\s+/).filter(Boolean).reduce((rows, word) => {
    const previous = rows.at(-1), candidate = previous ? `${previous} ${word}` : word;
    if (previous && measureText(candidate) > 176) rows.push(word); else rows[rows.length - 1] = candidate;
    return rows;
  }, ['']));
  const boxWidth = Math.min(202, Math.max(...lines.map(measureText), 48) + 20), boxHeight = 16 + lines.length * 15;
  const anchor = annotation.points[0];
  return { x: Math.max(4, Math.min(width - boxWidth - 4, anchor.x * width - 4)),
    y: Math.max(4, Math.min(height - boxHeight - 4, anchor.y * height - boxHeight)), width: boxWidth, height: boxHeight, lines };
}
function boxDistance(start, end, box) {
  const inside = point => point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;
  if (inside(start) || inside(end)) return 0;
  const corners = [{ x: box.x, y: box.y }, { x: box.x + box.width, y: box.y },
    { x: box.x + box.width, y: box.y + box.height }, { x: box.x, y: box.y + box.height }];
  return Math.min(...corners.map((point, index) => segmentDistance(start, end, point, corners[(index + 1) % 4])));
}

function visibleBrushSweep(from, to, width, height, visibleAt) {
  const steps = Math.max(1, Math.ceil(Math.hypot((to.x - from.x) * width, (to.y - from.y) * height)));
  const segments = []; let first = null, last = null;
  for (let index = 0; index <= steps; index++) {
    const point = { x: from.x + (to.x - from.x) * index / steps, y: from.y + (to.y - from.y) * index / steps };
    if (visibleAt(point)) {
      const pixel = { x: point.x * width, y: point.y * height };
      first ??= pixel; last = pixel;
    } else if (first) { segments.push([first, last]); first = last = null; }
  }
  if (first) segments.push([first, last]);
  return segments;
}

// Work in displayed pixels: the same visible line remains selectable after
// zooming or resizing. Sweep segments also catch fast drags between events.
export function findErasedAnnotation(annotations, from, to, { width, height, hiddenSymptoms = [], measureText = text => text.length * 7, brushVisibleAt = () => true, radius = 8 } = {}) {
  const pixel = point => ({ x: point.x * width, y: point.y * height }), start = pixel(from), end = pixel(to);
  let selected = null, nearest = Infinity, brushSweep = null;
  // Brushes are painted first; the other marks are painted above them.
  const painted = [...annotations.filter(item => item.tool === 'brush'), ...annotations.filter(item => item.tool !== 'brush')];
  for (const item of painted) {
    if (hiddenSymptoms.includes(item.symptom) || !item.points?.length || item.points.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y))) continue;
    const points = item.points.map(pixel); let distance = Infinity;
    if (item.tool === 'point') distance = pointSegmentDistance(points[0], start, end) - (9 + item.severity * 1.5 + 1.5);
    else if (item.tool === 'text') distance = boxDistance(start, end, annotationTextBox(item, { width, height }, measureText));
    else if (item.tool === 'brush') {
      // Brushes are clipped by the anatomy mask. A drag touching any other
      // anatomy region must not make its invisible connecting line selectable.
      // Keep only the mask-visible runs of this exact eraser path (at most one
      // displayed pixel between samples), while other tools use the full path.
      brushSweep ??= visibleBrushSweep(from, to, width, height, brushVisibleAt);
      for (const [visibleStart, visibleEnd] of brushSweep) {
        distance = Math.min(distance, pointSegmentDistance(points[0], visibleStart, visibleEnd));
        for (let index = 1; index < points.length; index++) distance = Math.min(distance,
          segmentDistance(visibleStart, visibleEnd, points[index - 1], points[index]));
      }
      distance -= (item.size ?? 28) / 2;
    } else if (item.tool === 'line' && points.length > 1) {
      const first = points[0], last = points.at(-1), lineWidth = 2 + item.severity * .7, head = annotationArrowHead(first, last, lineWidth);
      distance = Math.min(segmentDistance(start, end, first, last), ...head.map((point, index) => segmentDistance(start, end, point, head[(index + 1) % 3]))) - lineWidth / 2;
    }
    distance = Math.max(0, distance);
    // Equal-distance overlaps choose the uppermost visible mark only.
    if (distance <= radius && distance <= nearest) { selected = item; nearest = distance; }
  }
  return selected;
}
