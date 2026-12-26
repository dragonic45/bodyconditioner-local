import { surveyWrittenAt } from '../domain/surveyIntakeDates.js';
import { shopDateKey } from '../shopDate.js';

export function chartSurveyTimeline(items, chartDate) {
  return items.flatMap(item => {
    const writtenAt = surveyWrittenAt(item.writtenAt, item.submittedAt);
    return writtenAt && shopDateKey(writtenAt) <= chartDate ? [{ ...item, writtenAt }] : [];
  }).sort((left, right) => Date.parse(right.writtenAt) - Date.parse(left.writtenAt) || left.id.localeCompare(right.id));
}

export function suggestedSurveyDrawing(form) {
  if (form?.category === 'skin') return 'skin';
  if (form?.category !== 'body') return null;
  const areas = form.answers?.concerns;
  return Array.isArray(areas) && areas.length === 1 && areas[0] === 'tmj' ? 'tmj' : 'body';
}

export function surveyDrawingMarks(form, view) {
  if (form?.category !== 'body' || !['front', 'back'].includes(view) || !Array.isArray(form.bodyMarks)) return [];
  return form.bodyMarks.filter(mark => mark?.view === view && Number.isFinite(mark.x) && Number.isFinite(mark.y)
    && mark.x >= 0 && mark.x <= 1 && mark.y >= 0 && mark.y <= 1);
}
