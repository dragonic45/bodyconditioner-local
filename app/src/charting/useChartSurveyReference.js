import { useEffect, useMemo, useState } from 'react';
import { useSurveyIntakeFeed } from '../useSurveyIntakeFeed.js';
import { chartSurveyTimeline } from './chartSurveyReference.js';

export function useChartSurveyReference({ api, active, scope, customerId, storeId, chartDate, recordId }) {
  const feed = useSurveyIntakeFeed(api, { active, scope, customerId, auto: true });
  const surveys = useMemo(() => chartSurveyTimeline(feed.items, chartDate), [feed.items, chartDate]);
  const key = JSON.stringify([scope, customerId, storeId, recordId, chartDate]);
  const [choice, setChoice] = useState(null), [record, setRecord] = useState(null);
  const chosen = choice?.key === key ? surveys.find(item => item.id === choice.id) : null;
  const source = choice?.key === key && choice.id === 'none' ? null : chosen ?? surveys[0];
  const request = useMemo(() => ({ key, api, active, id: source?.id }), [key, api, active, source?.id]);
  useEffect(() => {
    if (!request.active || !request.id || !request.api?.readIntake) return;
    let current = true;
    Promise.resolve().then(() => request.api.readIntake(request.id)).then(value => {
      if (!current) return;
      if (value?.id !== request.id || value.customerId !== customerId || value.receipt?.storeId && value.receipt.storeId !== storeId || !value.form) {
        throw new Error('선택한 설문의 고객 연결을 다시 확인해 주세요.');
      }
      setRecord({ request, value });
    }).catch(error => { if (current) setRecord({ request, error: error?.message || '설문 표시를 불러오지 못했습니다.' }); });
    return () => { current = false; };
  }, [request, customerId, storeId]);
  const current = record?.request === request ? record : null;
  return { surveys, source, form: current?.value?.form ?? null, error: current?.error || feed.error,
    loading: feed.loading || Boolean(source && !current), choice: choice?.key === key ? choice.id : '',
    choose: id => setChoice(id ? { key, id } : null) };
}
