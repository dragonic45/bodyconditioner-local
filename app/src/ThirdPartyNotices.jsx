import { useEffect, useState } from "react";
import { APP_EDITION } from "./domain/appEdition.js";
import { noticeDisplayText, selectNoticeComponents } from "./domain/componentNotices.js";
import { WindowsRuntimeNotice } from "./WindowsRuntimeNotice.jsx";
import { AndroidRuntimeNotice } from "./AndroidRuntimeNotice.jsx";
import { ASSET_CREATION_NOTICE } from "./domain/assetCreationNotice.js";
import "./thirdPartyNotices.css";

function NoticeItem({ item, catalog }) {
  const [expanded, setExpanded] = useState(false);
  return <details className="third-party-notice-item" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary><span><strong>{item.name}</strong><small>{item.purpose} · {item.version}</small></span><span className="third-party-license">{item.license}</span></summary>
    {expanded && <div className="third-party-notice-originals">
      {item.reviewNote && <p className="third-party-notice-review">{item.reviewNote}</p>}
      {[["공식 저장소", item.repository], ["사용 버전의 원본 소스", item.sourceUrl],
        ["사용 버전의 소스 내려받기", item.sourceArchiveUrl]].filter(([, url]) => url).map(([label, url]) =>
        <label className="android-notice-source" key={label}>{label}
          <input aria-label={`${item.name} ${label}`} readOnly value={url} onFocus={event => event.currentTarget.select()} />
        </label>)}
      {!!item.declaredLicenses?.length && <details><summary>이 버전이 선언한 이용 조건</summary>
        {item.declaredLicenses.map(license => <label className="android-notice-source" key={`${license.name}:${license.url}`}>{license.name}
          <input readOnly value={license.url} onFocus={event => event.currentTarget.select()} /></label>)}
      </details>}
      {item.notices.map(notice => {
        const text = noticeDisplayText(catalog, notice);
        return <section key={notice.file} aria-label={`${item.name} ${notice.file}`}><h3>{notice.file}</h3>
          {text ? <pre>{text}</pre> : <p role="alert">이 항목의 원문을 찾지 못했습니다.</p>}</section>;
      })}
    </div>}
  </details>;
}

export function ThirdPartyNotices({ platform = "browser" }) {
  const [open, setOpen] = useState(false), [catalogs, setCatalogs] = useState({}), [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0), [query, setQuery] = useState("");
  const [section, setSection] = useState("web"), [filter, setFilter] = useState("all"), [limit, setLimit] = useState(20);
  const selectedSection = (platform === "android" && section === "desktop") || (platform !== "android" && section === "android") ? "web" : section;
  const catalog = catalogs[selectedSection];
  const changeSection = value => { setSection(value); setQuery(""); setFilter("all"); setLimit(20); setError(false); };
  useEffect(() => {
    if (!open || catalog) return undefined;
    let alive = true;
    setError(false);
    // Included in the local app build; no NAS, employee login or external request.
    const task = selectedSection === "web" ? import("./generated/webThirdPartyNotices.json")
      : selectedSection === "android" ? import("./generated/androidThirdPartyNotices.json")
        : import("./generated/desktopThirdPartyNotices.json");
    task.then(module => {
      if (alive) setCatalogs(current => ({ ...current, [selectedSection]: module.default }));
    }).catch(() => { if (alive) setError(true); });
    return () => { alive = false; };
  }, [open, catalog, attempt, selectedSection]);
  const matches = selectNoticeComponents(catalog, { edition: APP_EDITION, filter, query });
  const total = selectNoticeComponents(catalog, { edition: APP_EDITION }).length;
  return <details className="third-party-notices" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>사용 구성요소·저작권 안내</summary>
    {open && <div className="third-party-notices-body">
      <section className="asset-creation-notice" aria-label={ASSET_CREATION_NOTICE.title}>
        <h3>{ASSET_CREATION_NOTICE.title}</h3>
        {ASSET_CREATION_NOTICE.paragraphs.map(text => <p key={text}>{text}</p>)}
      </section>
      <div className="third-party-notice-sections" role="group" aria-label="고지 범위">
        <button type="button" aria-pressed={selectedSection === "web"} onClick={() => changeSection("web")}>화면·글꼴</button>
        {platform === "android" ? <button type="button" aria-pressed={selectedSection === "android"} onClick={() => changeSection("android")}>Android 실행 구성요소</button>
          : <button type="button" aria-pressed={selectedSection === "desktop"} onClick={() => changeSection("desktop")}>PC 실행·제작 구성요소</button>}
      </div>
      {selectedSection === "desktop" && <WindowsRuntimeNotice />}
      {selectedSection === "android" && <AndroidRuntimeNotice />}
      {!catalog && !error && <p role="status">이 앱에 포함된 고지 원문을 여는 중입니다.</p>}
      {!catalog && error && <div role="alert"><p>고지 원문을 열지 못했습니다. 고객자료와 계정에는 영향이 없습니다.</p><button type="button" className="secondary-button" onClick={() => setAttempt(value => value + 1)}>다시 열기</button></div>}
      {catalog && <>
        <p>{catalog.scope} · 제작 기준 {catalog.buildVersion}</p>
        <label className="third-party-notices-search">구성요소 찾기<input type="search" value={query} onChange={event => { setQuery(event.target.value); setLimit(20); }} placeholder="이름·용도·라이선스" autoComplete="off" /></label>
        {selectedSection !== "web" && <label className="third-party-notices-filter">구분<select value={filter} onChange={event => { setFilter(event.target.value); setLimit(20); }}>
          <option value="all">전체 구성요소</option><option value="runtime">실행 의존 구성요소</option><option value="build">제작용 의존 구성요소</option><option value="review">원문 확인 필요</option>
        </select></label>}
        <span className="third-party-notices-count" role="status">{Math.min(limit, matches.length)}개 표시 · 검색 결과 {matches.length} / 전체 {total}개</span>
        {matches.length === 0 && <p>일치하는 구성요소가 없습니다.</p>}
        <div className="third-party-notices-list">{matches.slice(0, limit).map(item => <NoticeItem key={`${selectedSection}:${item.id ?? item.name}`} item={item} catalog={catalog} />)}</div>
        {matches.length > limit && <button type="button" className="secondary-button third-party-notices-more" onClick={() => setLimit(value => value + 20)}>20개 더 보기</button>}
        <p className="third-party-notices-scope">{catalog.excludedScope}</p>
      </>}
    </div>}
  </details>;
}
