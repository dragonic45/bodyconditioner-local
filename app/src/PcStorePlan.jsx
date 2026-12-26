import { CheckCircle, Clock, CloudSlash, Flask, Storefront, WarningCircle } from '@phosphor-icons/react';
import { PUBLIC_DISTRIBUTION, STORE_DEVELOPMENT_DISTRIBUTION } from './domain/appEdition.js';

const descriptions = {
  development: ['개발판', '매장 개발판을 사용하고 있습니다.', Flask],
  free: ['무료', '이 매장은 무료 기능을 사용하고 있습니다.', Storefront],
  paid: ['유료', '이 매장의 유료 구독이 확인됐습니다.', CheckCircle],
  sponsored: ['본사 지정', '본사 지정 기간 동안 결제 없이 유료 기능을 사용합니다.', CheckCircle],
  checking: ['확인 중', '이 매장의 이용 상태를 확인하고 있습니다.', Clock],
  pending: ['결제 확인 중', '결제 결과가 확인되면 이용 상태를 갱신합니다.', Clock],
  renewal: ['갱신 확인 필요', '갱신 결제가 확인될 때까지 기본 기능만 사용할 수 있습니다.', WarningCircle],
  restricted: ['매장 확인 필요', '사업자 확인 상태를 점검해 주세요. 현재 기본 기능만 사용할 수 있습니다.', WarningCircle],
  unknown: ['확인 필요', '매장 구독을 확인하지 못했습니다. 연결을 확인해 주세요.', WarningCircle],
};

export function PcStorePlan({ plan }) {
  if (!PUBLIC_DISTRIBUTION && !STORE_DEVELOPMENT_DISTRIBUTION) return null;
  const kind = STORE_DEVELOPMENT_DISTRIBUTION ? 'development' : plan?.kind ?? 'unknown';
  const previous = PUBLIC_DISTRIBUTION && plan?.previous === true;
  const [label, hint, Symbol] = descriptions[kind] ?? descriptions.unknown;
  const Icon = previous ? CloudSlash : Symbol;
  const title = previous ? '마지막으로 확인한 매장 구독 상태입니다. 연결되면 다시 확인합니다.' : hint;
  return <span className="pc-store-plan" data-plan={kind} role="status" aria-label="매장 이용 상태"
    aria-atomic="true" title={title}>
    <Icon size={15} weight="bold" aria-hidden="true" />
    {label}{previous && ' · 마지막 확인'}
  </span>;
}
