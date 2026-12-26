// Display data only. The server binds this DTO to its already verified OIDC
// subject; this shape check does not authenticate a member or grant a role.
export const WEBSITE_MEMBER_PROFILE_URL = 'https://bodyconditioner.kr/api/member/program-profile';
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const nickname = value => typeof value === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} _.-]{1,29}$/u.test(value);

export function copyWebsiteMemberProfile(value, expectedSiteUserId) {
  if (!value || ![Object.prototype,null].includes(Object.getPrototypeOf(value))
    || Reflect.ownKeys(value).length !== 2
    || !['siteUserId','nickname'].every(key => Object.hasOwn(Object.getOwnPropertyDescriptor(value,key) ?? {},'value'))
    || !uuid(value.siteUserId) || !nickname(value.nickname)
    || expectedSiteUserId !== undefined && value.siteUserId !== expectedSiteUserId) return null;
  return { siteUserId:value.siteUserId, nickname:value.nickname };
}
