export const CUSTOMER_SIGNATURE_CONSENT_WORDING_VERSION = "2026-11-03.1";

const relatedEnd = "마지막 해당 관리·운동일과 관련 이용권 종료일 중 늦은 날";
const normalText = value => typeof value === "string" ? value.trim() : "";

function requiredText(value, label) {
  const result = normalText(value);
  if (!result) throw new Error(`${label}을(를) 확인해 주세요.`);
  return result;
}

function ancillaryPeriod(item, label) {
  if (!item || !Number.isInteger(item.months) || item.months < 1 || !["related_use_end", "recorded_or_updated_at"].includes(item.startsFrom)) {
    throw new Error(`${label}의 실제 보관 기준을 확인해 주세요.`);
  }
  const start = item.startsFrom === "related_use_end" ? "관련 이용 종료일" : "해당 항목을 입력하거나 마지막으로 수정한 날";
  return `${start}부터 ${item.months % 12 === 0 ? `${item.months / 12}년` : `${item.months}개월`}`;
}

// This is a plain-text snapshot. It never reads a chart, questionnaire or health record.
export function buildPrivacyConsentDocument({ customer, storeName, operator, care, ancillaryRetention, requiresGuardian = false, retention } = {}) {
  const customerSnapshot = { id: requiredText(customer?.id, "고객"), name: requiredText(customer?.name, "고객 이름") };
  const operatorSnapshot = Object.fromEntries([
    ["businessName", "운영 사업체"], ["representative", "대표 성명"], ["contactName", "개인정보 문의 담당"], ["contact", "개인정보 문의 연락처"],
  ].map(([key, label]) => [key, requiredText(operator?.[key], label)]));
  const actualCare = { name: requiredText(care?.name, "안내할 관리명"), content: requiredText(care?.content, "안내할 관리 내용"), area: normalText(care?.area), day: normalText(care?.day) };
  const occupationPeriod = ancillaryPeriod(ancillaryRetention?.occupation, "직업군");
  const visitSourcePeriod = ancillaryPeriod(ancillaryRetention?.visitSource, "방문 경로");
  const sections = [
    { id: "care", title: "고객·실제 관리 내용과 설명", paragraphs: [
      `고객 이름: ${customerSnapshot.name}`, `관리명: ${actualCare.name}`, `수기·운동 내용·사용 제품 또는 기기 등: ${actualCare.content}`,
      ...(actualCare.area ? [`관리 부위·운동 형태: ${actualCare.area}`] : []),
      ...(actualCare.day ? [`이 안내가 적용되는 관리일·기간: ${actualCare.day}`] : []),
      "피부·바디관리는 손을 이용한 관리를 중심으로, 운동지도는 1:1 지도를 중심으로 진행합니다. 실제로 받으실 관리명과 내용은 시작 전에 담당자와 확인해 주세요. 이용 금액·횟수·환불 조건은 별도 계약서 또는 이용권 안내에서 확인하실 수 있습니다.",
      "관리 방법과 접촉 부위, 강도, 주의사항에 대해 설명을 듣고 질문하실 수 있습니다. 원하지 않는 부위나 동작은 시작 전에 알려주세요. 진행 중 불편하면 바로 말씀해 주세요. 방법이나 강도를 조정하거나 진행을 중단할 수 있습니다.",
      "저는 받을 관리·운동의 설명을 확인하고 질문할 기회를 안내받았습니다. 원하지 않는 부위·동작이나 불편한 점을 담당자에게 말할 수 있음을 확인했습니다.",
    ] },
    { id: "generalCurrent", title: "현재 예약·계약에 필요한 일반 개인정보 이용", paragraphs: [
      "이름·생년월일·연락처와 예약 내용은 고객 확인, 연령에 맞는 절차 안내, 이용 연락, 해당 방문의 기록 연결에 필요한 범위에서 사용합니다. 현재 예약·계약을 이행하는 데 필요한 동안 처리합니다.",
      "그 밖의 상담에서는 해당 관리에 필요한 고민 부위·목표, 압·열감·향에 대한 선호, 원하거나 원하지 않는 관리와 실제 관리 내용을 선택하여 확인합니다. 성별은 상담에 필요한 경우 참고하며 ‘응답 안 함’을 선택할 수 있습니다. 상담 항목이나 메모에 건강 상태가 포함되면 아래 건강정보 안내를 따릅니다.",
    ] },
    { id: "generalRevisit", title: "일반 개인정보의 재방문 상담 보관·활용", paragraphs: [
      "항목: 필요한 이름·생년월일·연락처 등 기본정보와 해당 관리의 일반 상담·관리 기록",
      "목적: 다음 방문에서 고객과 이전 관리 내용을 확인하고 상담을 이어가기 위해 사용",
      `보관·이용기간: ${relatedEnd}부터 3년. 계속되는 이용권이 없는 1회 이용은 해당 관리·운동일부터 3년`,
      "건강정보가 포함된 문진·글·그림 차트는 아래의 건강정보 선택에 따릅니다. 직업군·방문 경로는 다음의 별도 목적·기간에 따릅니다.",
      "재방문 활용에 동의하지 않으셔도 현재 관리·운동을 이용하실 수 있습니다. 이전 기록을 활용한 연속 상담은 어려워 다음 방문 때 필요한 상담을 새로 할 수 있습니다. 현재 관리에 필요한 정보를 확인하기 어려우면 담당자가 가능한 관리 범위와 방법을 설명해 드립니다.",
      "재방문 활용에 동의하지 않은 일반정보는 현재 예약·계약 업무에 필요한 동안만 처리합니다. 업무가 끝나면 대표가 별도 보존 근거를 확인하고, 근거가 없는 자료는 지체 없이 파기합니다. 서명한 원본 등 별도 보존 자료는 각각의 기준을 따릅니다.",
    ], choice: { id: "generalRevisit", label: "일반 개인정보의 재방문 상담 보관·활용" } },
    { id: "occupation", title: "선택 부가정보: 직업군", paragraphs: [
      "직업군은 선택사항입니다. 답변이나 수집·이용에 동의하지 않아도 관리·운동 이용에 불이익이 없습니다. 실제 안내받고 선택한 범위에서만 사용합니다.",
      "항목: 직업군", "목적: 오래 유지하는 자세나 일상 활동을 고려한 상담", `보관·이용기간: ${occupationPeriod}`,
    ], choice: { id: "occupation", label: "직업군 수집·이용" } },
    { id: "visitSource", title: "선택 부가정보: 방문 경로", paragraphs: [
      "방문 경로는 선택사항입니다. 답변이나 수집·이용에 동의하지 않아도 관리·운동 이용에 불이익이 없습니다. 실제 안내받고 선택한 범위에서만 사용합니다.",
      "항목: 방문 경로", "목적: 매장을 알게 된 경로를 파악하여 안내 방법 개선", `보관·이용기간: ${visitSourcePeriod}`,
      `관련 이용 종료일은 ${relatedEnd}입니다. 계속되는 이용권이 없는 1회 이용은 해당 관리·운동일입니다.`,
      "이 안내의 목적은 해당 매장에서 고객님의 상담과 관리를 제공하는 것입니다. 본사의 고객 차트 열람이나 AI 학습을 위한 제공·전송 동의는 포함하지 않습니다.",
    ], choice: { id: "visitSource", label: "방문 경로 수집·이용" } },
    { id: "healthNotice", title: "건강정보의 별도 선택과 거절 안내", paragraphs: [
      "건강정보는 일반 개인정보와 구분하여 선택합니다. 모든 항목을 모든 고객에게 묻거나 기록하지 않고 해당 관리·운동에 필요한 항목만 확인합니다.",
      "필요한 경우 확인할 항목은 알레르기, 통증·불편한 부위, 피부 상태와 반응, 멍·상처 등 주의사항입니다. 치료·시술 중인 사항, 복용약의 변화, 임신·산후 주의사항도 해당 관리에 필요한 경우에만 확인합니다. 고객님이 알려주신 관련 건강 상태, 담당자가 확인한 상태, 관리 중 반응·경과와 필요한 측정 결과가 기록에 포함될 수 있습니다.",
      "건강정보 처리에 동의하지 않으실 수 있습니다. 필요한 정보를 확인하기 어려우면 담당자는 확인할 수 있는 정보를 바탕으로 가능한 관리 범위를 설명합니다. 특정 관리의 방법·강도를 조정하거나 해당 관리를 진행하기 어려울 수 있으나, 모든 관리의 이용이 자동으로 제한되는 것은 아닙니다. 재방문 활용을 거부하셔도 현재 관리에 필요한 처리에는 별도로 동의하실 수 있습니다.",
    ] },
    { id: "healthCurrent", title: "현재 관리·운동에 필요한 건강정보 처리", paragraphs: [
      "항목: 위 건강정보 중 현재 관리·운동에 필요한 항목과 상태·반응·경과",
      "목적: 현재 관리·운동의 내용·방법·강도를 정하고 진행 중 상태와 반응을 확인",
      "보관·이용기간: 동의하신 해당 관리·운동 제공에 필요한 동안",
      "아래 재방문 활용에 동의하지 않고 현재 관리에만 동의하시면, 건강 문진과 글·그림 차트는 프로그램에 입력하지 않고 별도의 종이 건강 메모·차트로 관리합니다. 프로그램에는 현재 예약·계약 등에 필요한 기본정보와 예약 내용을 기록합니다.",
      "이 종이 건강 메모·차트는 동의하신 해당 관리·운동 제공이 끝나면 대표가 별도 보존 근거를 확인하고, 더 이상 필요하지 않은 자료를 지체 없이 파기합니다. 재방문 상담을 위해 계속 보관하거나 프로그램에 옮기지 않습니다. 서명한 동의 증빙 원본의 보관 기준은 아래 ‘서명한 전자 원본의 보관’과 구별합니다.",
    ], choice: { id: "healthCurrent", label: "현재 관리·운동에 필요한 건강정보 처리" } },
    { id: "healthRevisit", title: "재방문 상담을 위한 건강정보 보관·활용", paragraphs: [
      "항목: 위 항목 중 실제 확인·기록한 관련 건강정보와 필요한 문진·관리 기록·글·그림 차트",
      "목적: 프로그램에 보관하여 다음 상담에서 이전 상태와 변화 내용을 확인",
      `보관·이용기간: ${relatedEnd}부터 3년. 계속되는 이용권이 없는 1회 이용은 해당 관리·운동일부터 3년`,
      "다른 관리의 이용이나 단순 연락만으로 관련 없는 과거 기록의 기간을 새로 시작하지 않습니다.",
    ], choice: { id: "healthRevisit", label: "재방문 상담을 위한 건강정보 보관·활용" } },
    { id: "signer", title: "선택 확인과 만 14세 미만의 법정대리인", paragraphs: [
      "저는 위의 항목·목적·기간과 동의하지 않을 때의 안내를 확인하고, 각 선택란에 제 의사를 표시했습니다.",
      "고객이 만 14세 미만이고 개인정보 처리에 동의가 필요한 경우, 법정대리인이 안내를 확인하고 위의 각 개인정보 선택을 결정해 주세요. 고객에게도 이해할 수 있는 말로 안내합니다.",
      "법정대리인의 성명·고객과의 관계·연락처·서명은 동의 확인과 필요한 연락에 사용하며, 서명한 전자 원본과 함께 아래 ‘서명한 전자 원본의 보관’의 기간 동안 보관합니다. 미성년자의 서비스 계약에 필요한 법정대리인 요건은 별도 계약에서 다룹니다.",
      ...(requiresGuardian ? ["저는 고객의 법정대리인으로서 안내를 확인하고, 각 개인정보 선택란에 표시한 의사를 확인합니다."] : []),
    ] },
    { id: "requests", title: "열람·정정·삭제·철회·활용 중단 요청", paragraphs: [
      `개인정보 안내에 대한 질문이나 열람·정정·삭제·동의 철회·활용 중단 요청은 개인정보 문의 담당 ${operatorSnapshot.contactName} (${operatorSnapshot.contact})에게 말씀해 주세요. 실제 고객과 요청하신 자료·범위를 확인한 뒤 처리 결과를 안내합니다.`,
      "활용 중단을 요청한 건강기록은 일반 상담·차팅에 활용하지 않도록 처리합니다. 매장관리자는 요청 처리나 별도 보존 사유 확인에 필요한 범위에서만 그 기록을 열람합니다. 다시 활용하려면 고객님의 새로운 확인 근거를 남기고 매장관리자가 명시적으로 재개합니다. 기존 자료가 남아 있거나 고객님이 다시 방문했다는 이유로 자동 재개하지 않습니다.",
      "이 화면의 새 동의 기록만으로 이미 중단한 건강정보 활용을 자동 재개하지 않습니다.",
      "활용 중단은 자료 삭제와 다릅니다. 보존할 근거가 없는 자료는 필요한 파기 처리를 진행합니다. 별도 보존이 필요한 자료는 대상·이유·필요 기간을 구별하여 설명하고, 요청에 따라 처리한 범위와 아직 확인·처리가 남은 범위를 함께 안내합니다. 필요한 조치를 하지 않는 경우에도 그 사유와 이의제기 방법을 안내합니다.",
    ] },
    { id: "retention", title: "서명한 전자 원본의 보관", paragraphs: [
      "매장 대표는 어떤 설명과 개인정보 선택이 있었는지 확인할 수 있도록 이 화면의 문서 원문·각 선택·서명·확인 시각을 매장 PC에 보관합니다. 서명 원본과 문서 전체는 본사에 전송하지 않습니다.",
      `기본 보관기간은 이 문서가 적용된 ${relatedEnd}부터 36개월(3년)입니다. 계속되는 이용권이 없는 1회 이용은 해당 관리·운동일을 기준으로 합니다.`,
      "이 기간은 설명·동의 내용을 확인하는 원본의 보관 기준입니다. 현재 관리에만 동의하여 별도로 작성한 건강 메모·차트를 함께 3년간 보관한다는 뜻은 아닙니다. 해당 건강 기록은 위 ‘현재 관리·운동에 필요한 건강정보 처리’의 기준을 따릅니다.",
      "보관기간이 지나도 프로그램이 원본을 자동 삭제하지 않습니다. 매장 대표가 별도 보존 근거와 필요한 자료·기간을 확인한 뒤 적용 기준에 따라 파기합니다. 실제 분쟁이나 법령상 보존의무가 있는 자료는 적용 근거와 필요한 자료·기간을 따로 확인하여 안내합니다. 새 양식 작성이나 운영 설정 변경만으로 과거의 선택·기간을 소급하여 바꾸지 않습니다.",
    ] },
  ];
  return {
    kind: "privacy_consent", wordingVersion: CUSTOMER_SIGNATURE_CONSENT_WORDING_VERSION,
    title: "관리 설명·개인정보 처리 안내 및 선택 확인", customer: customerSnapshot,
    storeName: requiredText(storeName, "매장 이름"), operator: operatorSnapshot, sections,
    choices: sections.filter(section => section.choice).map(section => ({ ...section.choice, required: true })),
    requiresGuardian: requiresGuardian === true, retention: retention == null ? null : structuredClone(retention),
    notice: "항목마다 동의 또는 동의하지 않음을 직접 선택해 주세요. 선택 내용과 서명은 매장 PC의 저장 확인을 받은 뒤 완료됩니다.",
  };
}
