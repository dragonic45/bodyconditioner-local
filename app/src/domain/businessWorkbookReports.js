import { isStaffManager } from '../staffRoute.js';
import { bundlePricePreview } from './bundlePricePreview.js';
import { CASH_KINDS, CASH_METHODS } from './cashLedger.js';

const col = (label, type = 'text', total = false, width) => ({ label, type, total, width });
const money = label => col(`${label} (원)`, 'money', true);
const ensure = role => { if (!isStaffManager(role)) throw new Error('관리자 권한을 확인해주세요.'); };
const present = row => !row.deletedAt && !row.dataRequestRedacted && !row.customerDataRequestRedacted;
const scoped = (rows, storeId) => {
  if (!storeId || rows.some(row => row.storeId !== storeId)) throw new Error('현재 매장의 조회 범위를 확인해주세요.');
  return rows.filter(present);
};
const basicColumns = [col('고객 ID'),col('고객명'),col('전화번호'),col('생년월일','date'),col('성별'),col('상태')];
const basicRow = c => [c.id,c.name,c.phone,c.birth,c.gender,c.status];

export function customerWorkbook({ customers, visits, role, storeId, scope }) {
  ensure(role); const people = scoped(customers,storeId), ids = new Set(people.map(c => c.id));
  const names = new Map(people.map(c => [c.id,c.name]));
  return { title:'고객 기본·이용내역', scope, notes:['현재 기기에 조회된 고객목록의 검색·정렬 범위입니다. 다른 기기의 전달 대기 자료를 포함한 전체 집계를 뜻하지 않습니다. 실제 수납·환급과 충전·포인트는 고객별 정산 및 수납 장부에서 별도로 내려받습니다.'], sheets:[
    { title:'고객 기본정보', columns:basicColumns, rows:people.map(basicRow) },
    { title:'이용 방문내역', columns:[col('방문 ID'),col('고객 ID'),col('고객명'),col('방문일','date'),col('회차'),col('책임관리사 ID')], rows:visits.filter(v => v.storeId === storeId && ids.has(v.customerId) && present(v)).map(v => [v.id,v.customerId,names.get(v.customerId),v.date,v.round,v.responsibleStaffId]) },
  ] };
}

export function appointmentWorkbook({ records, role, storeId, scope }) {
  ensure(role); const rows = scoped(records,storeId);
  return { title:'예약', scope, notes:['달력에서 선택한 기간·담당자 또는 관리실·취소 포함 필터를 적용했습니다. 예약은 실제 이용·결제 기록이 아닙니다.'], sheets:[
    { title:'예약 목록', columns:[col('예약 ID'),col('날짜','date'),col('시작'),col('종료'),col('상태'),col('고객 ID'),col('고객명'),col('프로그램', 'text', false, 44),col('담당자'),col('관리실'),col('메모','text',false,44)], rows:rows.map(r => {
      const time = minute => typeof minute === 'number' ? `${String(Math.floor(minute/60)).padStart(2,'0')}:${String(minute%60).padStart(2,'0')}` : '';
      return [r.id,r.date,time(r.start),time(r.end),r.status === 'cancelled' ? '취소' : r.status,r.customerId,r.customerName,r.segments.map(s => s.programName).join(' → '),r.segments.map(s => s.therapistName).join(' → '),r.segments.map(s => s.roomName).join(' → '),r.note];
    }) },
  ] };
}

export function programWorkbook({ programs, role, storeId, scope }) {
  ensure(role); const rows = scoped(programs,storeId);
  return { title:'프로그램 가격표', scope, notes:['현재 카탈로그 가격입니다. 과거 판매·고객 약정 금액을 바꾸지 않습니다.'], sheets:[
    { title:'단일 프로그램', columns:[col('프로그램 ID'),col('이름'),col('분류'),col('상태'),col('시간 (분)','number'),col('1회 가격 (원)','money'),col('권장 횟수','number'),col('설명','text',false,50)], rows:rows.map(p => [p.id,p.name,p.category,p.active === false ? '숨김' : '사용 중',p.duration,p.price,p.sessions,p.description]) },
  ] };
}

export function bundleWorkbook({ bundles, programs, role, storeId, scope }) {
  ensure(role); const rows = scoped(bundles,storeId);
  return { title:'결합상품 가격대', scope, notes:['개별 구매 가격대는 현재 카탈로그와 선택 가능한 구성 기준입니다. 빈칸은 구성·가격 미확인이며 0원이 아닙니다.'], sheets:[
    { title:'결합상품 가격대', columns:[col('상품 ID'),col('상품명'),col('유형'),col('상태'),col('상품 가격 (원)','money'),col('개별 구매 최소 (원)','money'),col('개별 구매 최대 (원)','money'),col('최소 차이 (원)','money'),col('최대 차이 (원)','money')], rows:rows.map(b => { const p = bundlePricePreview(b,programs,storeId); return [b.id,b.name,b.kind === 'fixed' ? '고정형' : '선택형',b.active ? '사용 중' : '숨김',p.price,p.min,p.max,p.savingMin,p.savingMax]; }) },
  ] };
}

export function comparisonWorkbook({ report, role, filters = {} }) {
  ensure(role); if (!report) throw new Error('집계를 확인해주세요.');
  return { title:'내부판매 통계', scope:`${report.periods.current.startDate} ~ ${report.periods.current.endDate} · ${report.periods.previous?.label ?? '비교 없음'} · 관리사 ${filters.staffId ?? '전체'} · 매장 ${filters.storeId ?? '현재'} · 분류 ${filters.category || '전체'}`, notes:[`내부판매는 실제 수납이 아닙니다. 잘못된 날짜·금액 등 화면 집계 제외 기록 ${report.excludedRecordCount}건. 개인 비교 제외·미확인 값은 화면 집계 결과를 그대로 따릅니다.`], sheets:[
    { title:'기간 합계', columns:[col('기간'),col('시작일','date'),col('종료일','date'),col('내부판매 (원)','money'),col('기록 수','number'),col('고객 수','number'),col('건당 평균 (원)','money'),col('확인 상태')], rows:[[report.periods.current,report.current],...(report.previous ? [[report.periods.previous,report.previous]] : [])].map(([p,s]) => [p.label,p.startDate,p.endDate,s.amount,s.recordCount,s.customerCount,s.averageAmount,s.comparisonUnavailable || '집계됨']) },
    { title:'날짜별 추이', columns:[col('기간'),money('현재 내부판매'),money('비교 내부판매')], rows:report.trend.map(r => [r.label,r.currentAmount,r.previousAmount]) },
    { title:'분포', columns:[col('항목'),col('분류'),money('내부판매'),col('기록 수','number'),col('비중','percent')], rows:report.distribution.map(r => [r.name,r.category,r.amount,r.recordCount,r.share]) },
  ] };
}

export function basicStatisticsWorkbook({ view, role, scope }) {
  ensure(role); if (!view?.authorization?.features?.basic || !view.basic) throw new Error('현재 분석 권한을 확인해주세요.');
  const {summary:s,dateAmounts,period:p} = view.basic;
  return { title:'기간 기본 통계', scope:`${p.startDate} ~ ${p.endDate} · ${scope}`, notes:['현재 허용된 기본 집계만 포함합니다. 내부판매와 실제 수납은 별도입니다.'], sheets:[
    { title:'기간 집계', columns:[col('시작일','date'),col('종료일','date'),col('내부판매 (원)','money'),col('기록 수','number'),col('고객 수','number'),col('건당 평균 (원)','money')], rows:[[p.startDate,p.endDate,s.amount,s.recordCount,s.customerCount,s.averageAmount]] },
    { title:'날짜별 내부판매', columns:[col('기간'),money('내부판매'),col('기록 수','number',true)], rows:dateAmounts.map(r => [r.label,r.amount,r.recordCount]) },
  ] };
}

export function customerCompositionWorkbook({ report, role, day }) {
  ensure(role);
  return { title:'고객 구성 통계',scope:`${day} 기준 · 현재 매장`,notes:[`현재 집계 ${report.total}명 · 보관 ${report.archived}명 · 전체 활용 중단 ${report.excluded}명 제외. 미입력·활용 중단 값은 원래 집계대로 구분합니다.`],sheets:[
    ...[['age','연령대'],['residence','거주 지역'],['work','주요 근무 지역']].map(([key,title])=>({title,note:`확인 ${report[key].known}명 · 미입력·미확인 ${report[key].missing}명 · 활용 중단 ${report[key].restricted ?? 0}명`,columns:[col('분류'),col('고객 수','number',true)],rows:report[key].rows.map(r=>[r.label,r.count])})),
  ] };
}

export function detailStatisticsWorkbook({ analytics, role, analysisView }) {
  ensure(role); const {labels} = analytics;
  const sheets = {
    program:{ title:'프로그램별 상세', columns:[col('프로그램'),col('분류'),col('관리 수','number',true),col('고객 수','number'),money('내부판매'),money('관리 기준가'),money('내부 차감'),col('횟수 사용','number',true),col('포인트 사용','number',true)], rows:analytics.programRows.map(r => [r.name,r.category,r.careCount,r.customerCount,r.internalSalesAmount,r.catalogValue,r.internalDeductedAmount,r.sessionUsed,r.mileageUsed]) },
    customer:{ title:'고객별 상세', columns:[col('고객 ID'),col('고객명'),col('전화번호'),col('관리 수','number',true),money('내부판매'),money('관리 기준가'),col('최근 관리일','date')], rows:analytics.customerRows.map(r => [r.customerId,r.name,r.phone,r.careCount,r.internalSalesAmount,r.catalogValue,r.latestCareDate]) },
    staff:{ title:'관리사별 상세', columns:[col('관리사 ID'),col('표시명'),col('관리 수','number',true),col('고객 수','number'),money('내부판매'),money('관리 기준가'),col('최근 기록일','date')], rows:analytics.staffRows.map(r => [r.staffId,r.displayName,r.careCount,r.customerCount,r.internalSalesAmount,r.catalogValue,r.latestDate]) },
  };
  return { title:'관리기록 상세 통계', scope:`${labels.period} · 분류 ${labels.category}`, notes:['현재 화면의 상세 집계입니다. 고객 수는 항목 간 중복되므로 합산하지 않습니다. 관리 기준가·내부판매·차감·포인트는 별도 단위입니다.'], sheets:[sheets[analysisView] ?? sheets.program] };
}

export function settlementWorkbook({ workspace, view, customer, role, visitId }) {
  ensure(role); if (workspace.customer.id !== customer.id || workspace.customer.storeId !== customer.storeId) throw new Error('고객 범위를 확인해주세요.');
  const s = workspace.summary;
  return { title:'고객 이용·정산', scope:`고객 ${customer.id} · ${visitId ? `선택 방문 ${visitId}` : '고객 전체 청구·충당'} · 현재 잔여·수납 요약은 고객 전체`, notes:['실제 수납·환급 합계와 내부판매·청구·충당은 별도입니다. 개별 수납·환급 전체 내역은 수납·환급 기록 화면에서 같은 고객을 선택해 내려받습니다.','충전 잔액(원)·횟수·포인트는 각각 별도 표로 제공하며 합산하지 않습니다.'], sheets:[
    { title:'고객 기본정보', columns:basicColumns, rows:[basicRow(customer)] },
    { title:'수납·환급 요약', columns:[col('전체 실제 수납 (원)','money'),col('전체 환급 (원)','money'),col('순수납 (원)','money'),col('전체 외상 (원)','money'),col('최근 방문','date'),col('최근 수납','date')], rows:[[s?.receipt,s?.refund,s?.net,workspace.totals.outstanding,s?.lastVisit,s?.lastReceipt]] },
    { title:'이용 방문', columns:[col('방문 ID'),col('방문일','date')], rows:workspace.visits.filter(r => !visitId || r.id === visitId).map(r => [r.id,r.date]) },
    { title:'청구·충당', columns:[col('청구 ID'),col('방문 ID'),col('일자','date'),col('내용'),col('상태'),money('청구'),money('수납 충당'),money('혜택 충당'),money('외상')], rows:view.charges.map(r => [r.id,r.visitId,r.date,r.label,r.status,r.status === 'void' ? null : r.amount,r.status === 'void' ? null : r.cashApplied,r.status === 'void' ? null : r.benefitApplied,r.status === 'void' ? null : r.outstanding]) },
    ...[['balance','충전 잔액','원'],['pass','횟수권 잔여','회'],['membership','기간 이용권 잔여','회'],['mileage','포인트 잔여','P']].map(([type,title,unit]) => ({ title, note:Array.isArray(s?.benefits) ? '고객 전체의 현재 잔여 · 사용 조건과 기한을 함께 확인해주세요.' : '현재 잔여를 확인하지 못했습니다. 0으로 처리하지 않았습니다.', columns:[col('이용권 ID'),col('이용권명'),col(`현재 잔여 (${unit})`,'number'),col('사용 조건'),col('기한','date')], rows:(s?.benefits ?? []).filter(r => r.type === type).map(r => [r.id,r.name,r.currentValue,r.availability,r.validUntil]) })),
  ] };
}

export function cashWorkbook({ rows, customers, role, storeId, from, to, customerId, voided }) {
  ensure(role); scoped(rows,storeId);
  const names = new Map(customers.filter(c => c.storeId === storeId).map(c => [c.id,c.name]));
  const known = rows.filter(present);
  return { title:'실제 수납·환급 내역', scope:`${from || '시작 제한 없음'} ~ ${to || '종료 제한 없음'} · 고객 ${customerId || '전체'}`, notes:['현재 장부의 날짜·고객 필터입니다. 취소 원기록과 취소 이력을 함께 보존하며 합계에서 제외합니다. 내부판매·충전 잔액·포인트와 합산하지 않습니다.'], sheets:[
    { title:'수납·환급 기록', columns:[col('기록 ID'),col('일자','date'),col('고객 ID'),col('고객명'),col('종류'),col('수단'),money('유효 수납'),money('유효 환급'),col('원기록 금액 (원)','money'),col('원기록 ID'),col('상태'),col('메모')], rows:known.map(r => [r.id,r.date,r.customerId,names.get(r.customerId),CASH_KINDS[r.kind] ?? r.kind,CASH_METHODS[r.method] ?? r.method,r.kind === 'receipt' && !voided.has(r.id) ? r.amount : null,r.kind === 'refund' && !voided.has(r.id) ? r.amount : null,r.amount,r.referenceId,voided.has(r.id) ? '취소됨' : r.kind === 'void' ? '취소 이력' : '유효',r.memo]) },
  ] };
}
