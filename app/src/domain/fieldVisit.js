export const FIELD_VISIT_ADDRESS_LIMIT = 140;
export const FIELD_VISIT_MAP_LINK_LIMIT = 512;

export function fieldVisitAddress(value) {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)) return null;
  const address = value.trim();
  return address.length > 0 && address.length <= FIELD_VISIT_ADDRESS_LIMIT ? address : null;
}

export function fieldVisitPoint(value) {
  const latitude = value?.latitude;
  const longitude = value?.longitude;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)
    || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude: Number(latitude.toFixed(6)), longitude: Number(longitude.toFixed(6)) };
}

export function parseFieldVisitPoint(text) {
  const match = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(text);
  return match ? fieldVisitPoint({ latitude: Number(match[1]), longitude: Number(match[2]) }) : null;
}

export function canonicalFieldVisitNaverUrl(value) {
  if (typeof value !== 'string' || value.length > FIELD_VISIT_MAP_LINK_LIMIT || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)) return null;
  let url;
  try { url = new URL(value.trim()); } catch { return null; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
  const placeId = url.hostname === 'map.naver.com' ? /^\/p\/entry\/place\/([1-9]\d{0,18})\/?$/.exec(url.pathname)?.[1]
    : ['m.place.naver.com', 'pcmap.place.naver.com'].includes(url.hostname) ? /^\/place\/([1-9]\d{0,18})(?:\/home)?\/?$/.exec(url.pathname)?.[1] : null;
  return placeId ? `https://map.naver.com/p/entry/place/${placeId}` : null;
}

export function validStoredFieldVisit(visit) {
  return !!visit && typeof visit === 'object' && Object.keys(visit).length === (Object.hasOwn(visit, 'naverMapUrl') ? 4 : 3)
    && typeof visit.address === 'string' && fieldVisitAddress(visit.address) === visit.address
    && typeof visit.staffId === 'string' && visit.staffId.trim().length > 0 && visit.staffId.length <= 120
    && (visit.point === null || !!fieldVisitPoint(visit.point) && Object.keys(visit.point).length === 2)
    && (!Object.hasOwn(visit, 'naverMapUrl') || typeof visit.naverMapUrl === 'string'
      && canonicalFieldVisitNaverUrl(visit.naverMapUrl) === visit.naverMapUrl);
}

export function fieldVisitDestination(action, place) {
  const address = fieldVisitAddress(place?.address);
  if (action === 'naver') {
    return canonicalFieldVisitNaverUrl(place?.naverMapUrl)
      ?? (address && address !== '.' && address !== '..' ? `https://map.naver.com/p/search/${encodeURIComponent(address)}` : null);
  }
  if (action !== 'map' && action !== 'directions') return null;
  const point = fieldVisitPoint(place?.point);
  if (point) {
    const { latitude, longitude } = point;
    const path = action === 'map' ? 'map' : 'to';
    const name = action === 'map' ? '' : `${encodeURIComponent('방문 목적지')},`;
    return `https://map.kakao.com/link/${path}/${name}${latitude},${longitude}`;
  }
  if (!address) return null;
  if (action === 'map') return `https://map.kakao.com/link/search/${encodeURIComponent(address)}`;
  const query = new URLSearchParams({ api: '1', destination: address, travelmode: 'driving', dir_action: 'navigate' });
  return `https://www.google.com/maps/dir/?${query}`;
}

export function canReadFieldVisit(record, settings, actor, phone) {
  const visit = record?.fieldVisit;
  if (!validStoredFieldVisit(visit) || actor?.authenticated !== true || record.storeId !== actor.storeId
    || record.deletedAt || record.status !== 'booked') return false;
  if (!phone && actor.role === 'director') return true;
  if (!['director', 'therapist'].includes(actor.role) || visit.staffId !== actor.id) return false;
  const assigned = settings.therapists.find(({ id }) => id === record.segments?.[0]?.therapistId);
  return assigned?.active === true && assigned.staffId === actor.id;
}
