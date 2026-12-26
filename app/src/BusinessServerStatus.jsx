import "./businessServerStatus.css";

const checkSchema = "BC-HQ-SERVICE-CHECK-1";
const validCheck = value => value?.schema === checkSchema && ["received", "failed", "not_configured", "not_checked"].includes(value.state) ? value : null;
const date = value => typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString("ko-KR") : "미확인";
const failureText = code => ({
  HQ_ACTION_UNSUPPORTED: "현재 서버에서는 이 상태 조회를 지원하지 않습니다.",
  HQ_SIGNED_PC_ROUTE_UNAVAILABLE: "현재 연결 경로에서 상태를 조회할 수 없습니다.",
  HQ_SERVICE_STATUS_INVALID: "응답 내용을 확인하지 못해 현재 보관 상태로 사용하지 않았습니다.",
  HQ_SERVICE_CHECK_UNAVAILABLE: "이번 상태 조회에 실패했습니다. 마지막 확인 정보가 있으면 아래에 따로 표시합니다.",
  HQ_SERVICE_CHECK_NOT_CONFIGURED: "서버 연결 설정을 먼저 확인해주세요.",
  HQ_SERVICE_CHECK_NOT_RUN: "아직 서버 상태를 조회하지 않았습니다.",
})[code] ?? "현재 서버 상태를 확인하지 못했습니다. ‘본사 연결·전달 확인’에서 다시 확인해주세요.";

function BackupFacts({ service, previous = false }) {
  const state = service.backupState;
  const stateText = previous
    ? { not_run: "당시 생성 전", running: "당시 만드는 중", saved: "당시 생성됨", failed: "당시 생성 실패" }
    : { not_run: "아직 생성 전", running: "만드는 중", saved: "생성됨", failed: "최근 생성 실패" };
  const lastSuccess = service.lastSuccessAt
    ? date(service.lastSuccessAt)
    : state === "not_run" ? previous ? "당시 아직 생성하지 않음" : "아직 생성하지 않음으로 확인" : "생성 시각 미확인";
  return <>
    <dl className="business-server-facts">
      <div><dt>서버 사본</dt><dd>{stateText[state] ?? "상태 미확인"}</dd></div>
      <div><dt>마지막 생성</dt><dd>{lastSuccess}</dd></div>
      <div><dt>다른 장치 보관·복구 시험</dt><dd>별도 확인 필요</dd></div>
    </dl>
    <p className="business-server-note">서버 사본 생성만으로 다른 장치 보관이나 복구 시험이 완료된 것은 아닙니다.</p>
    {!previous && state === "failed" && <p className="business-server-warning" role="alert">서버 사본 생성을 완료하지 못했습니다. 입력 기록은 지우지 말고 ‘본사 서버 보관 실패’라고 알려주세요.</p>}
  </>;
}

function MaintenanceResult({ result, previous = false }) {
  const observation = result?.observation;
  if (observation?.maintenance === "unsupported") return <p className="business-server-note">{previous ? "당시 연결은 보관 상태 조회를 지원하지 않았습니다." : "보관 상태 조회 미지원 · 중앙 응답은 확인했지만 이 연결에서는 서버 사본의 보관 상태를 제공하지 않습니다."}</p>;
  if (observation?.maintenance === "unavailable") return <p className="business-server-warning" role={previous ? undefined : "alert"}>{previous ? "당시 중앙 응답은 확인했지만 보관 상태 조회에 실패했습니다." : "보관 상태 조회 실패 · 중앙 응답은 확인했지만 서버 사본의 현재 상태를 읽지 못했습니다."}</p>;
  if (result?.service) return <><p className="business-server-note">{previous ? "아래는 그때 확인한 보관 정보입니다. 현재 상태를 뜻하지 않습니다." : "보관 상태를 확인했습니다."}</p><BackupFacts service={result.service} previous={previous} /></>;
  return <p className="business-server-note">{previous ? "당시 응답에 확인할 수 있는 보관 상태가 없었습니다." : "중앙 응답은 확인했지만 서버 보관 상태는 아직 확인하지 못했습니다."}</p>;
}

export function BusinessServerStatus({ connection = {} }) {
  const check = validCheck(connection.serviceCheck);
  const state = check?.state ?? "not_checked";
  const received = state === "received";
  const observation = received ? check.result?.observation : null;
  const last = validCheck(connection.lastServiceCheck);
  const previous = !received && last?.state === "received" ? last : null;
  const legacy = !check && !previous && connection.service ? connection.service : null;
  const centralLabel = !check ? "현재 응답 미확인" : received ? "응답 확인" : state === "not_configured" ? "연결 설정 필요" : state === "failed"
    ? check.code === "HQ_SERVICE_STATUS_INVALID" ? "응답 내용 확인 실패" : "이번 조회 실패"
    : "아직 확인하지 않음";
  return <details className="business-server-status"><summary>서버·보관 상태 확인</summary>
    <section className="business-server-current" aria-label="이번 서버 상태 확인">
      <dl className="business-server-facts">
        <div><dt>중앙 응답</dt><dd>{centralLabel}</dd></div>
        <div><dt>{received ? "이 PC에서 확인한 시각" : "이 PC의 조회 시도 시각"}</dt><dd>{date(check?.checkedAt)}</dd></div>
        {received && <div><dt>서버가 확인한 시각</dt><dd>{observation?.checkedAt ? date(observation.checkedAt) : "서버 확인 시각 미제공"}</dd></div>}
      </dl>
      {received ? <MaintenanceResult result={check.result} /> : <p className={state === "failed" ? "business-server-warning" : "business-server-note"} role={state === "failed" ? "alert" : undefined}>{check ? failureText(check.code ?? (state === "not_configured" ? "HQ_SERVICE_CHECK_NOT_CONFIGURED" : "HQ_SERVICE_CHECK_NOT_RUN")) : "현재 중앙 응답을 확인한 정보가 없습니다. ‘본사 연결·전달 확인’에서 다시 확인해주세요."}</p>}
    </section>
    {previous && <section className="business-server-previous" aria-label="마지막 확인 정보 · 과거 자료">
      <h4>마지막 확인 정보 · 과거 자료</h4><p className="business-server-note">이번 조회의 결과와 구분해 보관한 정보입니다.</p>
      <dl className="business-server-facts"><div><dt>이 PC에서 확인한 시각</dt><dd>{date(previous.checkedAt)}</dd></div><div><dt>서버가 확인한 시각</dt><dd>{previous.result?.observation?.checkedAt ? date(previous.result.observation.checkedAt) : "서버 확인 시각 미제공"}</dd></div></dl>
      <MaintenanceResult result={previous.result} previous />
    </section>}
    {legacy && <section className="business-server-previous" aria-label="예전 보관 정보 · 현재 상태 미확인"><h4>예전 보관 정보 · 현재 상태 미확인</h4><p className="business-server-note">이전 방식으로 보관한 자료입니다. 현재 중앙 응답이나 보관 상태를 확인한 결과로 사용하지 않습니다. 확인 시각도 미확인입니다.</p><BackupFacts service={legacy} previous /></section>}
    {!received && !previous && !legacy && <p className="business-server-note">확인한 서버 보관 정보가 아직 없습니다. 본사 연결 여부와 별개로 현재 기기에서 업무할 수 있습니다.</p>}
  </details>;
}
