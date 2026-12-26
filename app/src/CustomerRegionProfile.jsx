import { useEffect, useRef, useState } from "react";
import { CustomerRegionPicker } from "./CustomerRegionPicker.jsx";
import { CUSTOMER_REGION_FIELDS, customerRegionCatalog } from "./domain/customerRegions.js";
import "./CustomerLocalStatistics.css";

const restricted = (customer, field) => customer.customerUseRestricted?.wholeRecord
  || customer.customerUseRestricted?.fields?.includes(field);
const safeValue = (customer, field) => restricted(customer, field) ? null : customer[field] ?? null;
const safetyToken = (customer, field) => JSON.stringify([Boolean(restricted(customer, field)), customer[field] == null,
  (customer.dataRequestRedactions ?? []).filter(item => item.field === field).map(item => [item.requestId, item.processedAt])]);

export function CustomerRegionProfile({ customer, save, onDirtyChange }) {
  const [draft, setDraft] = useState(() => Object.fromEntries(CUSTOMER_REGION_FIELDS.map(field => [field, safeValue(customer, field)])));
  const [changes, setChanges] = useState({}), [busy, setBusy] = useState(false), [error, setError] = useState(""), [status, setStatus] = useState("");
  const basis = useRef(customer.revision), latest = useRef(customer), previous = useRef(customer);
  latest.current = customer;
  const dirty = Object.keys(changes).length > 0;
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  function reload() {
    setDraft(Object.fromEntries(CUSTOMER_REGION_FIELDS.map(field => [field, safeValue(latest.current, field)])));
    basis.current = latest.current.revision; setChanges({}); setError(""); setStatus("");
  }
  useEffect(() => {
    if (!dirty) {
      setDraft(Object.fromEntries(CUSTOMER_REGION_FIELDS.map(field => [field, safeValue(customer, field)])));
      basis.current = customer.revision;
    } else {
      const invalidated = CUSTOMER_REGION_FIELDS.filter(field => safetyToken(previous.current, field) !== safetyToken(customer, field)
        && (restricted(customer, field) || customer[field] == null || (customer.dataRequestRedactions ?? []).length > (previous.current.dataRequestRedactions ?? []).length));
      if (invalidated.length) {
        setDraft(old => ({ ...old, ...Object.fromEntries(invalidated.map(field => [field, safeValue(customer, field)])) }));
        setChanges(old => Object.fromEntries(Object.entries(old).filter(([field]) => !invalidated.includes(field))));
        setStatus("다른 화면에서 정리하거나 사용을 중단한 지역은 편집 내용에서도 제외했습니다.");
      }
    }
    previous.current = customer;
  }, [customer, dirty]);
  useEffect(() => {
    if (!dirty) return undefined;
    const guard = event => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty]);
  const change = (field, value) => { setDraft(old => ({ ...old, [field]: value })); setChanges(old => ({ ...old, [field]: value?.code ?? null })); setStatus(""); };
  async function commit() {
    if (!dirty || busy) return;
    setBusy(true); setError(""); setStatus("");
    try {
      const saved = await save({ customerId: customer.id, storeId: customer.storeId, expectedRevision: basis.current, changes });
      basis.current = saved.revision; setDraft(Object.fromEntries(CUSTOMER_REGION_FIELDS.map(field => [field, saved[field] ?? null])));
      setChanges({}); setStatus("고객 지역을 저장했습니다.");
    } catch (cause) { setError(`${cause?.message ?? "지역을 저장하지 못했습니다."} 선택한 내용은 유지됩니다.`); }
    finally { setBusy(false); }
  }
  return <details className="customer-region-profile"><summary>거주·근무 지역</summary>
    <div className="customer-region-profile-editor">
      {CUSTOMER_REGION_FIELDS.map(field => <div key={field}>
        <CustomerRegionPicker key={safetyToken(customer, field)} catalog={customerRegionCatalog()} label={field === "residenceRegion" ? "거주 지역" : "주요 근무 지역"}
          value={restricted(customer, field) ? null : draft[field]} onChange={value => change(field, value)} disabled={busy || Boolean(restricted(customer, field))} />
        {restricted(customer, field) && <p>이 지역 정보는 현재 사용이 중단되어 있습니다.</p>}
      </div>)}
      {error && <p className="form-error" role="alert">{error}</p>}{status && <p role="status">{status}</p>}
      <div className="customer-region-profile-actions"><button type="button" className="secondary-button" disabled={busy || !dirty}
        onClick={() => { if (!dirty || window.confirm("지역의 저장하지 않은 변경을 버리고 현재 기록을 다시 불러올까요?")) reload(); }}>다시 불러오기</button>
        <button type="button" className="primary-button" disabled={busy || !dirty} onClick={commit}>{busy ? "저장 중" : "지역 저장"}</button></div>
    </div>
  </details>;
}
