export const STAFF_CAPTION_REFERENCE = '직원 목소리 확인';
export const CAPTION_REVIEW_SCOPE = 'caption-review';

export function isStaffCaptionReference(text) {
  const normalized = text.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '');
  return normalized === '직원목소리확인' || normalized === '직원목소리확인합니다';
}

const koreanCounts = { 한: '1', 두: '2', 세: '3', 네: '4', 다섯: '5', 여섯: '6', 일곱: '7', 여덟: '8', 아홉: '9', 열: '10' };
const sideWords = { 좌측: '왼쪽', 우측: '오른쪽', 양측: '양쪽' };

function importantCaptionTerms(input) {
  const text = input.normalize('NFKC');
  const sides = (text.match(/왼쪽|오른쪽|양쪽|좌측|우측|양측/gu) ?? []).map(side => sideWords[side] ?? side);
  const negatives = (text.match(/(?:^|\s)(?:안|못)\s+|지\s*(?:않|못|마)|없(?:어|었|는|습|다|고)|아니(?:에|예|다|고|었)|금지/gu) ?? []).length;
  const counts = Array.from(text.matchAll(/(\d+(?:[.,]\d+)?|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*(개월|점|회|분|시|일|주|원)/gu),
    ([, number, unit]) => [koreanCounts[number] ?? number, unit]);
  return [sides, negatives, counts];
}

export function captionNeedsReview(streaming, refined) {
  return Boolean(streaming && refined && JSON.stringify(importantCaptionTerms(streaming)) !== JSON.stringify(importantCaptionTerms(refined)));
}
