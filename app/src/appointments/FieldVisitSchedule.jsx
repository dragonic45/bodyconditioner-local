import { useState } from 'react';
import { ArrowSquareOut, CalendarBlank, ClipboardText, MapPinLine, NavigationArrow, PencilSimple } from '@phosphor-icons/react';
import { FIELD_VISIT_ADDRESS_LIMIT, FIELD_VISIT_MAP_LINK_LIMIT, canReadFieldVisit, fieldVisitAddress, fieldVisitDestination, parseFieldVisitPoint } from '../domain/fieldVisit.js';
import { minuteLabel } from '../domain/localAppointments.js';
import './fieldVisitSchedule.css';

function DestinationAction({ action, place, preview, onPreviewMap }) {
  const [status, setStatus] = useState(null);
  const [opening, setOpening] = useState(false);
  const href = fieldVisitDestination(action, place);
  const native = Boolean(globalThis.__TAURI_INTERNALS__ || globalThis.__TAURI__);
  const isMap = action === 'map';
  const label = isMap ? '지도에서 확인' : '네이버지도 열기';
  const content = <>{isMap ? <MapPinLine aria-hidden="true" /> : <NavigationArrow aria-hidden="true" />}{label}</>;
  async function open() {
    if (!href || opening) return;
    setStatus(null);
    if (preview) {
      if (isMap) onPreviewMap?.();
      else setStatus({ preview: true });
      return;
    }
    setOpening(true);
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const response = await invoke('open_field_visit_map', { action, address: isMap && place.point ? '' : place.address,
        point: isMap ? place.point ?? null : null, naverMapUrl: isMap ? null : place.naverMapUrl ?? null });
      if (response?.state !== 'requested') throw new Error('FIELD_VISIT_MAP_OPEN_FAILED');
      setStatus({ message: '지도 앱에 열기를 요청했습니다.' });
    } catch {
      setStatus({ error: true, message: '지도를 열지 못했습니다. 주소를 복사해 지도 앱에 넣어 주세요.' });
    } finally { setOpening(false); }
  }
  return <div className="field-visit-action">
    {preview || native || !href
      ? <button className={isMap ? 'secondary-button' : 'primary-button'} type="button" onClick={open} disabled={!href || opening}>{content}</button>
      : <a className={`field-visit-link ${isMap ? 'secondary-button' : 'primary-button'}`} href={href} target="_blank" rel="noopener noreferrer">{content}<ArrowSquareOut aria-hidden="true" /></a>}
    {status?.preview && <div className="field-visit-nav-preview" role="status" data-visit-preview-destination={href}>
      <strong>{place.naverMapUrl ? '네이버지도 공유 장소' : '네이버지도 주소 검색'}</strong>
      <span>{place.address}</span>
      <small>가상 검수 화면입니다. 외부 지도 앱은 열리지 않습니다.</small>
    </div>}
    {status?.message && <p className="field-visit-notice" role={status.error ? 'alert' : 'status'}>{status.message}</p>}
  </div>;
}

function CopyAddress({ address }) {
  const [message, setMessage] = useState('');
  return <div className="field-visit-action"><button type="button" className="secondary-button" onClick={async () => {
    try { await navigator.clipboard.writeText(address); setMessage('주소를 복사했습니다.'); }
    catch { setMessage('아래 주소를 선택해 복사해 주세요.'); }
  }}><ClipboardText aria-hidden="true" />주소 복사</button>
    {message && <div role="status" className="field-visit-notice">{message}<input aria-label="복사할 방문 주소" value={address} readOnly onFocus={event => event.currentTarget.select()} /></div>}
  </div>;
}

function PreviewMap({ spot, address, point }) {
  return <figure className="field-visit-map" data-visit-pin={`${point.latitude},${point.longitude}`}>
    <div className="field-visit-map-canvas" style={{ '--visit-pin-x': `${spot?.x ?? 52}%`, '--visit-pin-y': `${spot?.y ?? 55}%` }} aria-hidden="true">
      <span className="field-visit-map-water" /><span className="field-visit-map-park" />
      <span className="field-visit-map-road road-main" /><span className="field-visit-map-road road-north" /><span className="field-visit-map-road road-east" />
      <span className="field-visit-map-sign road-name">가상 검수로</span><span className="field-visit-map-sign park-name">근린공원</span>
      <span className="field-visit-map-pin"><MapPinLine weight="fill" /><span>방문 입구</span></span>
      <span className="field-visit-map-symbol">N ↑</span>
    </div>
    <figcaption><span>가상 지도 · {address}</span><small>{point.latitude}, {point.longitude}</small></figcaption>
  </figure>;
}

export function FieldVisitAddressFields({ value, onChange, preview }) {
  const [mapOpen, setMapOpen] = useState(false);
  const [coordinates, setCoordinates] = useState(value?.point ? `${value.point.latitude}, ${value.point.longitude}` : '');
  const [coordinateError, setCoordinateError] = useState(false);
  function changeAddress(address) {
    setCoordinates(''); setCoordinateError(false); setMapOpen(false);
    onChange({ address, point: null });
  }
  function applyPoint(point) {
    if (!point) { setCoordinateError(true); return; }
    setCoordinates(`${point.latitude}, ${point.longitude}`); setCoordinateError(false);
    onChange({ ...value, point });
  }
  const address = fieldVisitAddress(value.address);
  const spot = preview?.spots.find(candidate => candidate.address === address);
  return <section className="field-visit-address-fields" aria-label="방문지 설정">
    <label>방문 주소<input autoComplete="off" required maxLength={FIELD_VISIT_ADDRESS_LIMIT} value={value.address}
      onChange={event => changeAddress(event.target.value)} placeholder="예: 울산 울주군 가상 검수로 24" /></label>
    <label>네이버지도 공유 링크 (선택)<input autoComplete="off" inputMode="url" maxLength={FIELD_VISIT_MAP_LINK_LIMIT}
      value={value.naverMapUrl ?? ''} onChange={event => onChange({ ...value, naverMapUrl: event.target.value })}
      placeholder="네이버지도에서 복사한 장소 링크" /></label>
    {preview && <div className="field-visit-sample-addresses" aria-label="가상 예시 주소">{preview.spots.map((candidate, index) => <button type="button" className="secondary-button" key={candidate.address} onClick={() => changeAddress(candidate.address)}>예시 주소 {index + 1}</button>)}</div>}
    <DestinationAction key={address} action="map" place={{ address }} preview={preview} onPreviewMap={() => setMapOpen(true)} />
    {preview && mapOpen && (spot ? <div className="field-visit-look-up">
      <PreviewMap spot={spot} point={spot.point} address={spot.address} />
      <button type="button" className="primary-button" onClick={() => { applyPoint(spot.point); setMapOpen(false); }}>이 입구 핀 사용</button>
    </div> : <p role="status" className="field-visit-notice">가상 지도에서는 예시 주소의 입구를 확인할 수 있습니다.</p>)}
    <details className="field-visit-coordinates" open={!preview || undefined}>
      <summary>입구 좌표 입력</summary>
      <label>입구 좌표<input value={coordinates} maxLength={80} onChange={event => { setCoordinates(event.target.value); setCoordinateError(false); }}
        placeholder="위도, 경도" aria-invalid={coordinateError || undefined} /></label>
      <button type="button" className="secondary-button" disabled={!address || !coordinates.trim()} onClick={() => applyPoint(parseFieldVisitPoint(coordinates))}>입구 핀 적용</button>
      {value.point && <button type="button" className="secondary-button" onClick={() => { setCoordinates(''); setCoordinateError(false); onChange({ ...value, point: null }); }}>핀 지우기</button>}
      {coordinateError && <p role="alert" className="field-visit-notice">위도, 경도 순서로 입력해 주세요.</p>}
    </details>
    <p className="field-visit-notice" role="status">{value.point ? '입구 핀이 지정되었습니다. PC 지도에서 확인할 수 있습니다.' : '공유 링크가 없으면 폴드에서 예약 주소를 네이버지도에서 검색합니다.'}</p>
  </section>;
}

export function FieldVisitSchedule({ records, settings, actor, date, phone, preview, onEdit }) {
  const [selectedId, setSelectedId] = useState(null);
  const visits = records.filter(record => record.date === date && canReadFieldVisit(record, settings, actor, phone))
    .sort((left, right) => left.start - right.start || left.id.localeCompare(right.id));
  const selected = visits.find(record => record.id === selectedId) ?? visits[0];
  return <section className={`field-visit-schedule${phone ? ' is-phone' : ''}`} aria-labelledby="field-visit-schedule-title">
    <div className="field-visit-schedule-heading"><div><CalendarBlank aria-hidden="true" /><h2 id="field-visit-schedule-title">{phone ? '내 방문 일정' : '방문 일정'}</h2></div><span>{date} · {visits.length}건</span></div>
    {visits.length === 0 ? <p className="field-visit-empty">이 날짜의 {phone ? '배정된 ' : ''}방문 예약이 없습니다.</p> : <div className="field-visit-schedule-grid">
      {phone ? visits.map(record => <article key={`${record.id}:${record.revision}`} className="field-visit-destination">
        <div className="field-visit-time"><time>{minuteLabel(record.start)}</time><span>{record.customerName}</span></div>
        <p className="field-visit-address">{record.fieldVisit.address}</p>
        <DestinationAction action="naver" place={record.fieldVisit} preview={preview} /><CopyAddress address={record.fieldVisit.address} />
      </article>) : <>
        <ul className="field-visit-list" aria-label="날짜별 방문 예약">{visits.map(record => <li key={record.id}>
          <button type="button" aria-pressed={record.id === selected.id} onClick={() => setSelectedId(record.id)}>
            <span className="field-visit-time"><time>{minuteLabel(record.start)}</time>{record.customerName}</span>
            <span>{record.segments[0].therapistName}</span>
          </button>
        </li>)}</ul>
        <article className="field-visit-destination" key={`${selected.id}:${selected.revision}`}>
          <div className="field-visit-time"><MapPinLine aria-hidden="true" /><strong>선택한 방문지</strong></div>
          <p className="field-visit-address">{selected.fieldVisit.address}</p>
          {preview && selected.fieldVisit.point && <PreviewMap spot={preview.spots.find(spot => spot.address === selected.fieldVisit.address)} point={selected.fieldVisit.point} address={selected.fieldVisit.address} />}
          <div className="field-visit-card-actions">
            {(!preview || !selected.fieldVisit.point) && <DestinationAction action="map" place={selected.fieldVisit} preview={preview} onPreviewMap={() => onEdit?.(selected)} />}
            {onEdit && <button type="button" className="secondary-button" onClick={() => onEdit(selected)}><PencilSimple aria-hidden="true" />예약 수정</button>}
          </div>
        </article>
      </>}
    </div>}
  </section>;
}
