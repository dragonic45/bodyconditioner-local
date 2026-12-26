import { buildProgramConsulting } from "./domain/consultingPortfolio.js";
import { MoneyField } from "./MoneyField.jsx";
import { formatWon } from "./money.js";

export function ProgramConsultingPanel({ plan, programs, activity, prices, storeId }) {
  const view = buildProgramConsulting({ plan, programs, activity, prices, storeId });
  return <section className="settings-card"><h2>어떤 프로그램의 방문이 더 필요한가요?</h2>
    {!view.rows.length ? <p>‘목표·운영 여건 설정’에서 프로그램별 목표 횟수를 추가해주세요.</p> : <>
      <div className="business-table"><table className="data-table"><thead><tr><th>프로그램</th><th>목표</th><th>완료 기록</th><th>목표까지</th><th>오늘 이후 예약</th><th>공개 가격 비교 · 60분 환산</th></tr></thead><tbody>{view.rows.map(row => <tr key={row.programId}>
        <th scope="row">{row.name}{!row.active && <small>현재 운영 중지</small>}</th><td>{row.targetVisits}회</td><td>{row.completed}회</td><td><strong>{row.remaining}회</strong></td><td>{row.scheduled}건</td>
        <td>{row.priceReferenceMedian == null ? "연결한 가격 없음" : <>{formatWon(row.priceReferenceMedian)}<small>직접 확인한 {row.priceReferenceCount}개 가격의 중간값 · {row.priceReferenceDates[0]}~{row.priceReferenceDates.at(-1)}</small></>}{row.currentHourlyPrice != null && <small>우리 프로그램 {formatWon(row.currentHourlyPrice)}</small>}</td>
      </tr>)}</tbody></table></div>
      <div className="business-metrics"><div><small>프로그램 목표의 예상 금액</small><strong>{formatWon(view.plannedRevenue)}</strong></div><div><small>목표에 필요한 관리시간</small><strong>{view.plannedMinutes == null ? "프로그램 확인 필요" : `${Math.ceil(view.plannedMinutes / 60)}시간`}</strong></div><div><small>입력한 운영 여건</small><strong>{Math.floor(view.capacityMinutes / 60)}시간</strong></div><div><small>목표 수용 여부</small><strong>{view.plannedMinutes == null ? "확인 필요" : view.plannedMinutes > view.capacityMinutes ? "시간 부족" : "시간 범위 내"}</strong></div></div>
      <small>완료한 관리 기록의 방문별 횟수입니다. 예약을 완료로 세거나 이용권 판매 수량을 방문 수로 바꾸지 않습니다. 한 방문에 여러 프로그램을 받으면 프로그램별로 각각 집계합니다. 가격 중간값은 시장 평균이 아닙니다.</small>
    </>}
  </section>;
}

export function ProgramTargetEditor({ draft, setDraft, programs, disabled }) {
  const targets = draft.programTargets ?? [];
  const update = (index, value) => setDraft({ ...draft, programTargets: targets.map((row, i) => i === index ? { ...row, ...value } : row) });
  const next = programs.find(program => !program.deletedAt && program.active !== false && !targets.some(row => row.programId === program.id));
  return <fieldset className="business-program-targets" disabled={disabled}><legend>프로그램별 월 목표</legend>
    {targets.map((row, index) => <div className="business-target-row" key={row.programId}>
      <label>프로그램<select value={row.programId} onChange={e => { const program = programs.find(item => item.id === e.target.value); update(index, { programId: program.id, expectedSpend: program.price }); }}>{programs.filter(program => program.id === row.programId || (!program.deletedAt && program.active !== false && !targets.some(item => item.programId === program.id))).map(program => <option key={program.id} value={program.id}>{program.name}</option>)}</select></label>
      <label>목표 횟수<input type="number" min="0" max="10000" step="1" required value={row.targetVisits} onChange={e => update(index, { targetVisits: e.target.value })} /></label>
      <MoneyField label="1회 예상 금액" value={row.expectedSpend} onChange={value => update(index, { expectedSpend: value })} />
      <button type="button" className="secondary-button" aria-label={`${programs.find(p => p.id === row.programId)?.name ?? "프로그램"} 목표 제외`} onClick={() => setDraft({ ...draft, programTargets: targets.filter((_, i) => i !== index) })}>제외</button>
    </div>)}
    <button type="button" className="secondary-button" disabled={!next || targets.length >= 100} onClick={() => setDraft({ ...draft, programTargets: [...targets, { programId: next.id, targetVisits: 10, expectedSpend: next.price }] })}>프로그램 목표 추가</button>
    <small>목표 설정은 프로그램 가격·예약·혜택을 바꾸지 않습니다. 예상 금액은 할인 등을 고려해 직접 정해주세요.</small>
  </fieldset>;
}
