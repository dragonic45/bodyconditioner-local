import { useMemo } from "react";
import { WorkbookExportButton } from './WorkbookExportButton.jsx';
import { customerCompositionWorkbook } from './domain/businessWorkbookReports.js';
import { isStaffManager } from './staffRoute.js';
import { buildCustomerLocalStatistics } from "./domain/customerLocalStatistics.js";
import "./CustomerLocalStatistics.css";

function Distribution({ title, group, total }) {
  return <section className="customer-statistics-card">
    <h3>{title}</h3>
    <p className="customer-statistics-basis">확인 {group.known}명 · 미입력·미확인 {group.missing}명{group.restricted > 0 && ` · 활용 중단 ${group.restricted}명`}</p>
    {group.rows.length ? <div className="customer-statistics-rows">{group.rows.map(row => <div key={row.key} className="customer-statistics-row">
      <span>{row.label}</span><progress value={row.count} max={Math.max(1, total)} aria-label={`${row.label} ${row.count}명`} />
      <strong>{row.count}명 <small>({total ? (row.count * 100 / total).toFixed(1) : "0.0"}%)</small></strong>
    </div>)}</div> : <p className="customer-statistics-empty">아직 입력된 지역이 없습니다. 고객 관리에서 고객을 선택해 지역을 기록할 수 있습니다.</p>}
    {group.previousCatalog > 0 && <p className="customer-statistics-basis">이전 지역 목록으로 기록한 {group.previousCatalog}명은 당시 명칭으로 표시합니다.</p>}
  </section>;
}

export function CustomerLocalStatistics({ customers, archivedCustomers, controls, storeId, day, exportRole = null }) {
  const report = useMemo(() => buildCustomerLocalStatistics({ customers, archivedCustomers, controls, storeId, day }),
    [customers, archivedCustomers, controls, storeId, day]);
  return <section className="customer-local-statistics" aria-label="현재 매장 고객 구성">
    <WorkbookExportButton allowed={isStaffManager(exportRole)} scopeKey={JSON.stringify([storeId,day,exportRole])} build={() => customerCompositionWorkbook({report,role:exportRole,day})} />
    <div className="customer-statistics-heading"><div><h2>우리 매장 고객 구성</h2><p>{day} 기준 · 현재 매장 PC에 있는 고객을 한 명씩 셉니다.</p></div><strong>{report.total}명</strong></div>
    <p className="customer-statistics-note">비율은 현재 집계 대상 {report.total}명 기준입니다. 보관 고객 {report.archived}명 · 전체 활용 중단 {report.excluded}명은 제외했습니다.{report.total < 10 && " 고객 수가 적어 경향을 일반화하기 어렵습니다."}</p>
    <div className="customer-statistics-grid">
      <Distribution title="연령대" group={report.age} total={report.total} />
      <Distribution title="거주 지역" group={report.residence} total={report.total} />
      <Distribution title="주요 근무 지역" group={report.work} total={report.total} />
    </div>
    <p className="customer-statistics-note">지역은 고객이 선택 입력한 현재 기록입니다. 거주·근무 지역을 서로 대신 채우거나 과거 방문 당시의 지역으로 해석하지 않습니다. 피부 관련 관찰과 문진은 기존 차팅에서 확인합니다.</p>
  </section>;
}
