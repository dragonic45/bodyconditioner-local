// Only product wording. Never read the current chart, identity, balance or order.
export const supportTopics = Object.freeze([
  { id:"plan", label:"결제 후 잠금", category:"bug", title:"결제 후에도 유료 기능이 잠겨요",
    prompt:"어느 메뉴가 언제부터 잠겼나요? 다시 결제하지 말고 보이는 문구를 적어 주세요.",
    cue:"잠긴 메뉴와 대략적인 시각을 알려 주세요. 다시 결제할 필요는 없습니다." },
  { id:"credit", label:"AI 차감 확인", category:"bug", title:"AI 크레딧 차감 내역을 확인하고 싶어요",
    prompt:"사용한 기능과 대략적인 시각을 적어 주세요. 확인 중인 요청은 다시 실행하지 마세요.",
    cue:"사용한 AI 기능과 대략적인 시각을 알려 주세요. 같은 작업을 다시 실행하지 마세요." },
  { id:"billing", label:"해지·환불 문의", category:"inconvenience", title:"갱신 해지나 환불에 대해 문의합니다",
    prompt:"다음 결제를 멈추려는지, 이번 결제의 환불을 문의하는지 적어 주세요. 제보만으로 해지나 환불이 처리되지는 않습니다.",
    cue:"다음 갱신 중단과 이번 결제 환불 중 어떤 도움이 필요한지 알려 주세요." },
  { id:"idea", label:"개선 제안", category:"suggestion", title:"업무 화면 개선을 제안합니다",
    prompt:"어느 화면에서 어떤 작업이 더 편해지면 좋을지 적어 주세요.",
    cue:"화면 이름과 줄이고 싶은 작업 한 가지를 알려 주세요." },
].map(Object.freeze));

// A locked menu does not establish that a customer has paid.
const menuTitles = new Map([
  ["today","오늘의 업무"], ["appointments","예약"], ["benefits","장부"], ["receipts","장부"],
  ["sales","관리기록 통계"], ["surveys","설문 조회"], ["service-feedback","관리 이용 후기"],
].map(([id,label]) => [id, label + " 메뉴가 잠겨요"]));

export function lockedSupportTitle(id) {
  return menuTitles.get(id) ?? "";
}

export function applySupportTopic(draft, topic) {
  // Never overwrite a custom title or change any other field.
  const preset = supportTopics.some(item => item.title === draft.title) || [...menuTitles.values()].includes(draft.title);
  return {category:topic.category, title:!draft.title.trim() || preset ? topic.title : draft.title};
}
