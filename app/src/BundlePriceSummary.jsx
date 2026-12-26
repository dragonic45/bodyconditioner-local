import { bundlePricePreview } from "./domain/bundlePricePreview.js";

export const bundleWon = value => value == null ? "가격 미등록" : `${value.toLocaleString("ko-KR")}원`;
export const bundlePriceRange = (min, max) => min === max ? bundleWon(min) : `${min.toLocaleString("ko-KR")}~${bundleWon(max)}`;
const percent = value => value > 0 && value < .1 ? "0.1% 미만" : `${value.toLocaleString("ko-KR", { maximumFractionDigits: 1 })}%`;
const percentRange = (min, max) => Math.abs(max - min) < .0000001 ? percent(min) : `${percent(min)}~${percent(max)}`;

export function BundlePriceSummary({ bundle, programs, storeId, selections }) {
  const value = bundlePricePreview(bundle, programs, storeId, selections);
  let difference = "가격을 입력해주세요", rate = "", tone = "neutral";
  if (!value.complete) difference = "구성을 선택해주세요";
  else if (value.savingMin !== null) {
    if (value.savingMin === 0 && value.savingMax === 0) difference = "가격 차이 없음";
    else if (value.savingMin >= 0) {
      difference = `${bundlePriceRange(value.savingMin, value.savingMax)} 할인`; tone = "discount";
      if (value.discountMin !== null) rate = `${percentRange(value.discountMin, value.discountMax)} 할인`;
    } else if (value.savingMax <= 0) {
      difference = `${bundlePriceRange(-value.savingMax, -value.savingMin)} 높음`; tone = "premium";
      if (value.discountMin !== null && value.discountMax !== null) rate = `${percentRange(-value.discountMax, -value.discountMin)} 높음`;
    } else {
      difference = `${bundleWon(-value.savingMin)} 높음 ~ ${bundleWon(value.savingMax)} 할인`; tone = "mixed";
      if (value.discountMin !== null) rate = `${percent(-value.discountMin)} 높음 ~ ${percent(value.discountMax)} 할인`;
    }
    if (value.min === 0) rate = "0원 기준 구성은 할인율 계산 제외";
  }
  return <section className={`bundle-price-preview is-${tone}`} aria-label="결합상품 가격 비교" aria-live="polite" aria-atomic="true">
    <header><strong>구성·가격 비교</strong><span>현재 프로그램 가격 기준</span></header>
    <dl><div><dt>개별 구매 합계{value.ranged ? " · 선택에 따라" : ""}</dt><dd>{value.complete ? bundlePriceRange(value.min, value.max) : "—"}</dd></div>
      <div><dt>결합상품 가격</dt><dd>{value.price !== null ? bundleWon(value.price) : "미입력"}</dd></div>
      <div className="bundle-price-difference"><dt>{tone === "discount" ? "할인 금액·할인율" : "개별 구매와의 차이"}</dt><dd>{difference}<small>{rate}</small></dd></div></dl>
    {value.ranged && <p>선택형은 고르는 프로그램에 따라 합계와 할인율이 달라집니다.</p>}
  </section>;
}
