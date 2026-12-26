import { getStorePlan } from "./domain/storePlans.js";
import { STORE_RELEASE_POLICY } from './domain/storeReleasePolicy.js';
import { proposedOperatingSettings, validateOperatingSettingsInput, effectiveDevicePolicy, effectiveCustomerPaperPolicy, DEVICE_POLICY_TRIAL_ID, PAPER_RETENTION_ANCHORS } from "./domain/headquartersOperatingSettings.js";

const planName = id => id === DEVICE_POLICY_TRIAL_ID ? "30일 체험" : getStorePlan(id)?.name ?? id;
const countText = value => value === null ? "미정 · 미설정" : `${value}대`;
const paperName = mode => mode === "blank" ? "A · 빈 인적사항 양식" : "B · 선택 고객의 기존 정보 채움";
const periodText = months => Number(months) > 0 && Number(months) % 12 === 0 ? `${Number(months) / 12}년 (${months}개월)` : `${months}개월`;
export function operatingSettingsDraft(record) {
  const input = record?.settings ?? proposedOperatingSettings();
  const devicePolicy = effectiveDevicePolicy(input.devicePolicy);
  const paper = effectiveCustomerPaperPolicy(input.paperPolicy);
  return { limits: devicePolicy.limits.map(row => ({ planId: row.planId, pc: row.pc === null ? "" : String(row.pc), smart: row.smart === null ? "" : String(row.smart) })),
    paperMode: input.paperPolicy.mode, retention: Object.fromEntries(Object.entries(paper.ancillaryRetention).map(([key, value]) => [key, { ...value, months: String(value.months) }])) };
}
export function operatingSettingsInput(values) {
  const number = text => {
    const value = text.trim();
    if (value === "") return null;
    if (!/^[0-9]+$/.test(value)) throw Object.assign(new Error("HQ_OPERATING_SETTINGS_INVALID"), { code: "HQ_OPERATING_SETTINGS_INVALID" });
    return Number(value);
  };
  const input = proposedOperatingSettings();
  input.devicePolicy.limits = values.limits.map(row => ({ planId: row.planId, pc: number(row.pc), smart: number(row.smart) }));
  input.paperPolicy.mode = values.paperMode;
  input.paperPolicy.ancillaryRetention = Object.fromEntries(Object.entries(values.retention).map(([key, value]) => [key, { months: number(value.months), startsFrom: value.startsFrom }]));
  return validateOperatingSettingsInput(input);
}
function RetentionTable({ policy, values, onChange, before }) {
  const current = policy ? effectiveCustomerPaperPolicy(policy).ancillaryRetention : values;
  const previous = before ? effectiveCustomerPaperPolicy(before).ancillaryRetention : null;
  const text = item => `${periodText(item.months)} · ${PAPER_RETENTION_ANCHORS[item.startsFrom]}부터`;
  return <div className="business-table hq-operating-table"><table><caption>부가정보 보관 기준 · 다음 양식 준비부터</caption><thead><tr><th>항목</th><th>기간</th><th>계산 시작점</th></tr></thead><tbody>
    {[["occupation", "직업군"], ["visitSource", "방문 경로"]].map(([key, label]) => <tr key={key}><th scope="row">{label}</th>{onChange ? <><td><label><span className="sr-only">{label} 보관기간 (개월)</span><input inputMode="numeric" pattern="[0-9]+" maxLength={9} required value={current[key].months} onChange={e => onChange(key, { ...current[key], months: e.target.value })} /><span>개월</span></label>{/^[0-9]+$/.test(current[key].months) && Number(current[key].months) > 0 && Number(current[key].months) % 12 === 0 && <small>{Number(current[key].months) / 12}년</small>}</td><td><label><span className="sr-only">{label} 계산 시작점</span><select value={current[key].startsFrom} onChange={e => onChange(key, { ...current[key], startsFrom: e.target.value })}>{Object.entries(PAPER_RETENTION_ANCHORS).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label></td></>
      : <td colSpan={2}>{previous && text(previous[key]) !== text(current[key]) && <><del>{text(previous[key])}</del><span> → </span></>}{text(current[key])}</td>}</tr>)}
  </tbody></table><p>관련 이용 종료일은 해당 마지막 관리·운동일과 관련 이용권 종료일 중 늦은 날입니다. 입력·수정일은 그 부가항목을 기준으로 합니다. 기간은 1개월 이상의 정수로 입력합니다.</p></div>;
}
function ScopeNote() {
  if (!STORE_RELEASE_POLICY.featureTiersEnabled) return <div className="hq-operating-note"><p>구독 등급과 상품별 기기 한도는 현재 적용하지 않습니다. 기존 기준은 이력으로 보관하고, 등록 기기와 직원의 매장별 접근 권한은 유지합니다.</p></div>;
  return <div className="hq-operating-note"><p>등록해 둔 수가 아니라 동시에 업무를 사용하는 기기 수를 기준으로 합니다. 같은 기기의 창·로그인은 중복 계산하지 않습니다.</p>
    <p>새 기준은 신규·다음 이용 기간부터 적용하는 기준입니다. 현재 이용 기간은 유지합니다.</p>
    <p>이 화면은 운영 기준을 저장합니다. 저장만으로 실제 기기 사용을 제한하거나 연결을 끊지 않으며, 매장별 적용 상태를 뜻하지 않습니다.</p></div>;
}
function LimitsTable({ limits, before = null, onChange = null, autoFocus = false }) {
  if (!STORE_RELEASE_POLICY.featureTiersEnabled) return <details className="hq-operating-note"><summary>이전 상품별 기기 기준 · 보관 이력</summary>
    <ul>{limits.map(row => <li key={row.planId}>{planName(row.planId)} · PC {countText(row.pc)} · 스마트기기 {countText(row.smart)}</li>)}</ul></details>;
  return <div className="business-table hq-operating-table"><table className="data-table"><caption>상품별 동시사용 기기 한도</caption>
    <thead><tr><th scope="col">상품</th><th scope="col">PC</th><th scope="col">스마트기기</th></tr></thead>
    <tbody>{limits.map((row, i) => <tr key={row.planId}><th scope="row">{planName(row.planId)}</th>{["pc", "smart"].map(kind => <td key={kind}>
      {onChange ? <label><span className="sr-only">{planName(row.planId)} {kind === "pc" ? "PC" : "스마트기기"} 동시사용 한도</span>
        <input type="text" inputMode="numeric" pattern="[0-9]*" maxLength={16} value={row[kind]} placeholder="미정" autoFocus={autoFocus && i === 0 && kind === "pc"}
          onChange={event => onChange(i, kind, event.target.value)} /><span aria-hidden="true">대</span></label>
        : <>{before && before[i][kind] !== row[kind] && <><del>{countText(before[i][kind])}</del><span aria-hidden="true"> → </span></>}{countText(row[kind])}</>}
    </td>)}</tr>)}</tbody></table></div>;
}
export function HeadquartersOperatingSettings({ record, disabled, onEdit, onRefresh, onHistory, headingRef }) {
  const input = record?.settings ?? proposedOperatingSettings();
  const devicePolicy = effectiveDevicePolicy(input.devicePolicy);
  return <section className="hq-operating-settings" aria-label="본사 운영 설정"><header className="business-heading"><div><h3 ref={headingRef} tabIndex={-1}>본사 운영 설정</h3>
    <p>{record ? `중앙에 저장됨 · 기준 ${record.revision}` : "아직 중앙에 저장되지 않았습니다 · 아래는 저장 전 제시값입니다"}</p></div>
    <button type="button" className="secondary-button" aria-disabled={disabled} onClick={() => { if (!disabled) onRefresh(); }}>운영 설정 다시 읽기</button></header>
    <LimitsTable limits={devicePolicy.limits} /><ScopeNote />
    {STORE_RELEASE_POLICY.featureTiersEnabled && <p>빈값은 미정·미설정입니다. 0대나 무제한으로 해석하지 않습니다.</p>}
    <h4>종이 양식 준비 방식</h4><p>{paperName(input.paperPolicy.mode)}{!record && " · 기본 제시값"}</p>
    <p>고객 정보를 채울 때는 기존 이름·생년월일·연락처 세 항목만 사용합니다. 변경은 다음 양식 준비부터 적용하며 이미 편집 중인 내용은 덮지 않습니다.</p>
    <p>이 설정 저장과 고객 화면의 양식 준비·인쇄는 별개입니다. 출력만으로 서명·동의 완료를 기록하지 않습니다.</p>
    <RetentionTable policy={input.paperPolicy} />{!input.paperPolicy.ancillaryRetention && <p>이전 저장 기준에는 부가정보 기간이 없습니다. 새 양식에는 승인된 기본(직업군 36개월·관련 이용 종료, 방문 경로 12개월·입력/수정)을 해석해 사용하며 이전 원문은 유지합니다.</p>}
    <p>보관 기준 저장은 기존 고객자료를 삭제하거나 기존 서식·열린 양식을 변경하지 않습니다. 핵심 기록과 서명 종이 원본의 3년 기준은 별개로 유지합니다.</p>
    <div className="business-actions"><button type="button" className="primary-button" disabled={disabled} onClick={onEdit}>{STORE_RELEASE_POLICY.featureTiersEnabled ? '한도·출력 방식 수정' : '출력·보관 기준 수정'}</button>
      <button type="button" className="secondary-button" disabled={disabled} onClick={onHistory}>운영 설정 변경 내역</button></div>
  </section>;
}
export function OperatingSettingsEditor({ values, onChange }) {
  return <><h3>본사 운영 설정 수정</h3><p>{STORE_RELEASE_POLICY.featureTiersEnabled ? '상품을 나란히 비교해 수정한 뒤 변경 요약을 확인합니다. 빈칸은 미정으로 남습니다.' : '출력 방식과 보관 기준을 수정합니다. 이전 상품별 한도는 변경하지 않습니다.'}</p>
    <LimitsTable limits={values.limits} autoFocus onChange={(index, kind, text) => onChange({ ...values, limits: values.limits.map((row, i) => i === index ? { ...row, [kind]: text } : row) })} />
    <ScopeNote /><fieldset className="hq-operating-paper"><legend>다음 종이 양식 준비 방식</legend>
      {["blank", "customer_basic"].map(mode => <label key={mode}><input type="radio" name="paper-preparation-mode" value={mode} checked={values.paperMode === mode}
        onChange={() => onChange({ ...values, paperMode: mode })} />{paperName(mode)}</label>)}
      <p>B는 선택 고객의 기존 이름·생년월일·연락처만 채웁니다. 열린 편집 내용은 유지합니다.</p></fieldset>
    <RetentionTable values={values.retention} onChange={(key, value) => onChange({ ...values, retention: { ...values.retention, [key]: value } })} /></>;
}
export function OperatingSettingsReview({ before, after }) {
  const input = after.settings ?? after;
  return <><p>{before ? `중앙 기준 ${before.revision}의 변경 내용을 확인합니다.` : "저장 전 제시값과 작성 내용을 처음으로 중앙에 저장합니다."}</p>
    <LimitsTable limits={effectiveDevicePolicy(input.devicePolicy).limits} before={before ? effectiveDevicePolicy(before.settings.devicePolicy).limits : null} /><ScopeNote />
    <dl className="hq-directory-review"><div><dt>종이 준비 방식</dt><dd>{before && before.settings.paperPolicy.mode !== input.paperPolicy.mode && <><del>{paperName(before.settings.paperPolicy.mode)}</del><span aria-hidden="true"> → </span></>}{paperName(input.paperPolicy.mode)}</dd></div></dl>
    <RetentionTable policy={input.paperPolicy} before={before?.settings.paperPolicy} />
    <p>종이 양식 설정은 다음 준비부터 적용합니다. 이미 편집 중인 내용과 기존 고객자료는 바꾸지 않습니다.</p></>;
}
