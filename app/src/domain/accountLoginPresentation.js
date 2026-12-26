export const PC_IN_USE_MESSAGE = '다른 PC에서 이 업무계정을 사용 중입니다. 작성 중인 내용은 기존 PC에 남습니다. 기존 PC에서 작업을 저장하고 로그아웃한 뒤 이 PC에서 다시 로그인해 주세요.';

// Button routing only. Availability still comes from the native/server provider
// response; choosing a logo never creates an identity or grants a permission.
export function accountLoginButtons(providers, { siteFirst = false } = {}) {
  const available = new Set(providers ?? []);
  const buttons = ['bodyconditioner', 'google', 'naver'].map(provider => ({
    provider, route: provider, enabled: available.has(provider),
  }));
  if (!siteFirst) return buttons;

  const [website] = buttons;
  return website.enabled ? [website] : buttons.filter(button => button.enabled);
}
