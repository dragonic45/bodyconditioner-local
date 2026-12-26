import { benefitBindingFromStatus } from './native/benefitNativeClient.js';
import { requireBenefitBinding } from './domain/benefitNativeProtocol.js';

// Customer registration and benefit writes queue asynchronously. A confirmation
// document must wait for the existing local-PC publication, never guess its
// financial basis from the form that happens to be on screen.
export async function prepareCustomerSignatureFromClinic(input, { client, getRuntime }) {
  input = structuredClone(input);
  const { clinic, actor, blocked } = getRuntime();
  const expected = benefitBindingFromStatus(clinic.pairedHub);
  const check = () => {
    const current = getRuntime();
    requireBenefitBinding(expected, benefitBindingFromStatus(current.clinic.pairedHub));
    const customer = current.clinic.customers.find(row => row.id === input.customerId && row.storeId === expected.storeId && !row.deletedAt);
    if (blocked || current.blocked || current.actor?.id !== actor?.id || actor?.authenticated !== true
      || !['director', 'therapist'].includes(actor.role) || clinic.pairedHub.platform !== 'windows' || !customer) {
      throw Object.assign(new Error('현재 매장 직원과 고객을 다시 확인해 주세요.'), { code: 'CUSTOMER_SIGNATURE_PC_REQUIRED' });
    }
    if (customer.source === 'customer-import') {
      // Imported originals are deliberately excluded from the existing paired
      // workspace/benefit publication. Do not silently label them synthetic.
      if (input.kind !== 'ledger_ack') throw Object.assign(new Error('가져온 고객의 전자서명 연결이 아직 준비되지 않았습니다. 기존 종이 양식으로 확인해 주세요.'), { code: 'CUSTOMER_SIGNATURE_LOCAL_SOURCE_REQUIRED' });
    }
  };
  try {
    check();
    if (input.kind !== 'ledger_ack') await clinic.retryDeviceSync({ scope: 'customer', customerId: input.customerId, reason: 'customer_signature' }, actor);
    check();
    if (input.kind === 'ledger_ack') {
      const workspace = await clinic.readCustomerSettlement(input.customerId, actor);
      const { ledgerAcknowledgmentSnapshot } = await import('./domain/customerLedger.js');
      const actual = ledgerAcknowledgmentSnapshot(workspace, input.ledgerSnapshot?.chargeId);
      if (JSON.stringify(actual) !== JSON.stringify(input.ledgerSnapshot)) throw Object.assign(new Error('장부가 바뀌었습니다. 최신 관리금과 잔금을 확인한 뒤 다시 준비해 주세요.'), { code: 'CUSTOMER_SIGNATURE_BASIS_CHANGED' });
      check();
    }
    if (input.kind === 'benefit_ack') {
      await clinic.loadBenefitWorkspace(input.customerId, { sync: true });
      check();
    }
  } catch (error) {
    // Only this branch is known to precede the native prepare invocation.
    throw Object.assign(error instanceof Error ? error : new Error('현재 고객의 저장 상태를 확인해 주세요.'), { preparationNotSent: true });
  }
  const result = await client.prepare(input);
  check();
  return result;
}
