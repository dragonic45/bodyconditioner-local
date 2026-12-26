// Creation source confirmed by the project owner on 2026-09-29. This is not
// an independent trademark search or a licence for others to reuse the art.
export const ASSET_CREATION_NOTICE = Object.freeze({
  title: "그림·로고 제작 안내",
  confirmedAt: "2026-09-29",
  paragraphs: Object.freeze([
    "이 앱의 기본 체형·얼굴·턱관절 차트 그림과 바디컨디셔너 로고는 ChatGPT를 사용해 생성한 이미지입니다.",
    "기본 차트 그림은 기록을 돕는 설명용 도안이며, 특정 고객의 사진이나 검사 결과가 아닙니다.",
    "로고는 제작자가 상표 등록을 마쳤다고 확인했습니다. 상표 등록과 이미지의 저작권은 별개이며, 이 안내는 로고·그림의 무단 재사용을 허락하는 내용이 아닙니다.",
    "이 안내는 기본 이미지의 제작 출처를 설명합니다. 고객이 직접 입력·첨부한 기록을 AI 생성물로 표시하거나, 고객자료를 ChatGPT로 전송하는 기능이 아닙니다.",
  ]),
});
export function assetCreationNoticeText() {
  return [`바디컨디셔너 · ${ASSET_CREATION_NOTICE.title}`, ...ASSET_CREATION_NOTICE.paragraphs,
    `제작자 출처 확인일: ${ASSET_CREATION_NOTICE.confirmedAt}`, ""].join("\n\n");
}
