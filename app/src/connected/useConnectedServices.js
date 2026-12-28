import { useConnectedSignIn } from "./useConnectedSignIn.js";
import { useHeadquartersWorkspace } from "./useHeadquartersWorkspace.js";
import { useReleaseAndNoticeManagement } from "./useReleaseAndNoticeManagement.js";
import { useStoreSubscription } from "./useStoreSubscription.js";
import { useHeadquartersDirectory } from "./useHeadquartersDirectory.js";
import { useMarketInsights } from "./useMarketInsights.js";
import { useCatalogExchange } from "./useCatalogExchange.js";
import { useHeadquartersReporting } from "./useHeadquartersReporting.js";
import { useExternalReceipts } from "./useExternalReceipts.js";
import { useHeadquartersRequests } from "./useHeadquartersRequests.js";

export function useConnectedServices(context) {
  const connectedSignIn = useConnectedSignIn(context);
  const headquartersWorkspace = useHeadquartersWorkspace(context);
  const releaseAndNoticeManagement = useReleaseAndNoticeManagement(context);
  const storeSubscription = useStoreSubscription(context);
  const headquartersDirectory = useHeadquartersDirectory(context);
  const marketInsights = useMarketInsights(context);
  const catalogExchange = useCatalogExchange(context);
  const headquartersReporting = useHeadquartersReporting(context);
  const externalReceipts = useExternalReceipts(context);
  const headquartersRequests = useHeadquartersRequests(context);
  return {
    ...connectedSignIn,
    ...headquartersWorkspace,
    ...releaseAndNoticeManagement,
    ...storeSubscription,
    ...headquartersDirectory,
    ...marketInsights,
    ...catalogExchange,
    ...headquartersReporting,
    ...externalReceipts,
    ...headquartersRequests,
  };
}
