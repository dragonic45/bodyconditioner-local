// Owner-requested product attribution. This is not an Authenticode signature.
export const PROGRAM_CREATION_NOTICE = Object.freeze({
  title: "제작자·저작권·AI 활용 안내",
  publisher: "바디컨디셔너 (Body Conditioner)",
  copyright: "© 2026 Body Conditioner.",
  paragraphs: Object.freeze([
    "바디컨디셔너의 기획·검수 아래 OpenAI Codex 등 생성형 AI를 활용해 프로그램을 제작했습니다.",
    "기본 차트 그림·로고의 제작 출처와 외부 라이브러리·글꼴의 이용 조건은 아래 ‘사용 구성요소·저작권 안내’에서 확인할 수 있습니다.",
    "이 표기는 제작 과정을 설명합니다. 고객이 작성한 기록을 AI 생성물로 표시하거나 고객자료를 AI에 보내는 기능을 뜻하지 않습니다. 현재 제공 범위에 AI 진단·상담 기능은 포함하지 않습니다.",
    "외부 구성요소는 각각의 권리자와 이용 조건을 따릅니다. 이 제작 표기는 Windows 디지털 서명이나 저작권 등록 완료를 뜻하지 않습니다.",
  ]),
});

export function programCreationNoticeText() {
  return [PROGRAM_CREATION_NOTICE.title, `제작·운영: ${PROGRAM_CREATION_NOTICE.publisher}`,
    PROGRAM_CREATION_NOTICE.copyright, ...PROGRAM_CREATION_NOTICE.paragraphs, ""].join("\n\n");
}
