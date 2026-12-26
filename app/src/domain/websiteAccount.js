// Public trust anchors for the existing website. No account, role or secret is stored here.
export const WEBSITE_ACCOUNT_PROVIDER = 'bodyconditioner';
export const WEBSITE_AUTH_ORIGIN = 'https://offline-e8410ff1.invalid';
export const WEBSITE_ACCOUNT_ISSUER = `${WEBSITE_AUTH_ORIGIN}/auth/v1`;
export const WEBSITE_ACCOUNT_SCOPE = 'openid email';
export const WEBSITE_PROGRAM_AUTH_PATH = '/member/program-login';
// Compatibility hint only; it grants no identity, role, session or data access.
export const WEBSITE_ACCOUNT_CAPABILITY_HEADER = 'x-bc-account-login';
export const WEBSITE_ACCOUNT_CAPABILITY = 'website-account-v1';
export const centralLoginProvider = value => ['google','naver',WEBSITE_ACCOUNT_PROVIDER].includes(value);
export const centralLoginIssuer = provider => ({google:'https://accounts.google.com',naver:'https://nid.naver.com',bodyconditioner:WEBSITE_ACCOUNT_ISSUER})[provider] ?? null;
