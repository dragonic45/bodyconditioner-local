import { useCallback } from "react";
import { APP_EDITION } from "../domain/appEdition.js";
import { getStaffWorkRole } from "../domain/masterStoreAccess.js";
import {
  createStoreSubscriptionNativeExchange, createStorePaymentMethodRegistrationAdapter,
} from "../native/storeSubscriptionNativeClient.js";
import { createStoreUsageNativeExchange } from "../native/storeUsageNativeClient.js";

export function useStoreSubscription({
  bundleContext, pairedHubRef,
}) {
  const exchangeStoreTrial = useCallback(async (input, actor) => {
    const context = bundleContext(actor); context.assertCurrent();
    if (APP_EDITION !== "store" || getStaffWorkRole(actor) !== "director") throw new Error("현재 매장관리자로 확인해주세요.");
    const subscriptionExchange = pairedHubRef.current?.platform === "windows"
      ? createStoreSubscriptionNativeExchange(() => pairedHubRef.current)
      : null;
    const view = await createStoreUsageNativeExchange(() => pairedHubRef.current, { subscriptionExchange })(input);
    context.assertCurrent(); return view;
  }, [bundleContext]);
  const exchangeStoreSubscription = useCallback(async (input, actor) => {
    const context = bundleContext(actor); context.assertCurrent();
    if (APP_EDITION !== "store" || getStaffWorkRole(actor) !== "director") throw new Error("현재 매장관리자로 확인해주세요.");
    const view = await createStoreSubscriptionNativeExchange(() => pairedHubRef.current)(input);
    context.assertCurrent(); return view;
  }, [bundleContext]);
  const registerStorePaymentMethod = useCallback(async (input, actor) => {
    const context = bundleContext(actor); context.assertCurrent();
    if (APP_EDITION !== "store" || getStaffWorkRole(actor) !== "director" || pairedHubRef.current?.platform !== "windows") throw Object.assign(new Error("PC 관리자에서만 카드 등록을 진행할 수 있습니다."), { code: "HQ_STORE_SUBSCRIPTION_PC_REQUIRED" });
    const view = await createStorePaymentMethodRegistrationAdapter(() => pairedHubRef.current)(input);
    context.assertCurrent(); return view;
  }, [bundleContext]);
  const openStoreSubscriptionSite = useCallback(async actor => {
    const context = bundleContext(actor); context.assertCurrent();
    if (APP_EDITION !== "store" || getStaffWorkRole(actor) !== "director" || pairedHubRef.current?.platform !== "windows") throw new Error("현재 매장 PC의 관리자로 로그인해주세요.");
    const { openStoreSubscriptionSite: open } = await import("../native/storeSubscriptionSiteNativeClient.js");
    context.assertCurrent();
    const result = await open(() => pairedHubRef.current);
    context.assertCurrent(); return result;
  }, [bundleContext]);
  const openStoreSupportSite = useCallback(async actor => {
    const context = bundleContext(actor); context.assertCurrent();
    if (APP_EDITION !== "store" || getStaffWorkRole(actor) !== "director" || pairedHubRef.current?.platform !== "windows") throw new Error("현재 매장 PC의 관리자로 로그인해주세요.");
    const { openStoreSupportSite: open } = await import("../native/storeSupportSiteNativeClient.js");
    context.assertCurrent();
    const result = await open(() => pairedHubRef.current);
    context.assertCurrent(); return result;
  }, [bundleContext]);

  return {
    exchangeStoreTrial,
    exchangeStoreSubscription,
    registerStorePaymentMethod,
    openStoreSubscriptionSite,
    openStoreSupportSite,
  };
}
