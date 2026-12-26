// UI readiness is deliberately not a phone connection/synchronization receipt.
export function describePcConnectionPreparation(report) {
  const paths = Array.isArray(report?.paths) ? report.paths : [];
  const hasLan = paths.length > 0;
  const prepared = report?.firewall?.rules === "prepared" || report?.preparedThisTime === true;
  const network = report?.firewall?.network;
  const unknownPaths = Number.isInteger(report?.firewall?.unknownPathCount) && report.firewall.unknownPathCount > 0;
  const privateNetwork = ["private", "mixed"].includes(network) && !unknownPaths;
  const needsNetworkSettings = hasLan && (network === "not_private" || network === "mixed" || network === "unknown" || unknownPaths);
  const details = Array.isArray(report?.firewall?.paths) ? report.firewall.paths : [];
  const labels = {private:"개인 네트워크",public:"공용 네트워크",managed:"회사 관리망",unknown:"확인하지 못함"};
  const checkedPaths = paths.map(path => {
    const checks = details.filter(row => row?.address === path.address);
    const state = checks.length === 1 && Object.hasOwn(labels, checks[0].network) ? checks[0].network : "unknown";
    return {kind:path.kind === "ethernet" ? "유선랜" : "Wi-Fi",network:state,label:labels[state]};
  });
  return {
    hasLan, prepared, privateNetwork, needsNetworkSettings, paths:checkedPaths,
    canPrepare: report?.canPrepare === true && report?.servicesReady === true && hasLan && !prepared,
    summary: !report?.adaptersChecked ? "PC 연결 환경을 다시 확인해주세요."
      : !hasLan ? "PC의 랜선 또는 매장 Wi-Fi 연결이 필요합니다."
      : !report?.servicesReady ? "PC 내부 연결 서비스를 확인해야 합니다."
      : unknownPaths || network === "unknown" ? "일부 연결의 Windows 허용 상태를 확인하지 못했습니다. 연결별 상태를 다시 점검해주세요."
      : network === "not_private" ? "현재 연결은 공용 또는 회사 관리망입니다. 이 앱의 개인 네트워크 규칙만으로는 휴대기기 연결을 확인할 수 없습니다."
      : network === "mixed" ? "일부 연결만 개인 네트워크입니다. 휴대기기와 통할 매장 연결을 확인해주세요."
      : prepared && privateNetwork ? "PC 연결 준비를 확인했습니다. 휴대폰 연결은 아직 확인 전입니다."
      : "PC 서비스는 준비됐습니다. 아래 연결 허용 상태도 확인해주세요.",
    nextStep: !report?.adaptersChecked ? "다시 점검을 눌러 현재 연결을 확인하세요."
      : !hasLan ? "PC를 매장 공유기의 랜선 또는 Wi-Fi에 연결한 뒤 다시 점검하세요. PC에 Wi-Fi 카드가 없어도 됩니다."
      : !report?.servicesReady ? "작성 내용을 저장한 뒤 PC 앱을 정상 종료하고 다시 열어주세요. 새 계정은 만들지 마세요."
      : needsNetworkSettings ? "본인이 관리하는 매장 연결인지 확인한 뒤 Windows 연결 설정을 여세요. 회사 관리망은 담당자에게 확인하세요."
      : !prepared ? "실장·원장으로 로그인한 뒤 이 앱의 연결 허용을 준비하세요."
      : "휴대기기를 같은 매장 공유기에 연결해 실제 반영을 확인하세요. 이미 승인한 기기는 다시 등록하지 마세요.",
    network: !report?.adaptersChecked ? "확인하지 못함" : !hasLan ? "매장 연결 없음"
      : paths.map(path => path.kind === "ethernet" ? "유선랜" : "Wi-Fi").join(" · "),
    service: report?.servicesReady === true ? "준비됨" : "확인 필요",
    firewall: prepared ? "이 앱의 허용 규칙 준비됨"
      : report?.firewall?.rules === "not_prepared" ? "설치본 전용 규칙 준비 가능"
      : report?.firewall?.rules === "different" ? "기존 규칙 확인 필요" : "Windows 승인 후 확인 가능",
  };
}
