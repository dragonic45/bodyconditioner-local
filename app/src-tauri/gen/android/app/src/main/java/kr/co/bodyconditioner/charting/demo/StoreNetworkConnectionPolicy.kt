package kr.co.bodyconditioner.charting.demo

internal object StoreNetworkConnectionPolicy {
  const val VERSION = 1

  enum class Status(val wireValue: String) {
    READY("ready"),
    AWAITING_NETWORK("awaiting_network"),
    WIFI_DISABLED("wifi_disabled"),
    CLEANUP_PENDING("cleanup_pending"),
  }

  enum class Decision {
    USE_PINNED_LAN,
    USE_ALREADY_CONNECTED_STORE_NETWORK,
    USE_CONCURRENT_STORE_NETWORK,
    USE_MANUAL_TEMPORARY_STORE_NETWORK,
    WIFI_DISABLED,
    STORE_NETWORK_UNAVAILABLE,
    INTERNET_PRESERVATION_REQUIRED,
  }

  fun <Network : Any> selectVerifiedLan(
    verifiedNetwork: Network?,
    currentProfileAuthorityVerified: Boolean,
    temporaryStoreNetwork: Network?,
    isReady: (Network) -> Boolean,
    fallback: () -> Network?,
  ): Network? {
    if (verifiedNetwork != null && currentProfileAuthorityVerified && verifiedNetwork != temporaryStoreNetwork && isReady(verifiedNetwork))
      return verifiedNetwork
    return fallback()
  }

  fun decide(
    wifiEnabled: Boolean,
    pinnedLanAvailable: Boolean,
    connectedStoreNetworkAvailable: Boolean,
    storedStoreNetworkAvailable: Boolean,
    concurrentLocalOnlySupported: Boolean,
    explicitStoreNetworkFallbackAllowed: Boolean,
  ): Decision = when {
    !wifiEnabled -> Decision.WIFI_DISABLED
    pinnedLanAvailable -> Decision.USE_PINNED_LAN
    connectedStoreNetworkAvailable -> Decision.USE_ALREADY_CONNECTED_STORE_NETWORK
    !storedStoreNetworkAvailable -> Decision.STORE_NETWORK_UNAVAILABLE
    !explicitStoreNetworkFallbackAllowed -> Decision.INTERNET_PRESERVATION_REQUIRED
    concurrentLocalOnlySupported -> Decision.USE_CONCURRENT_STORE_NETWORK
    explicitStoreNetworkFallbackAllowed -> Decision.USE_MANUAL_TEMPORARY_STORE_NETWORK
    else -> Decision.INTERNET_PRESERVATION_REQUIRED
  }

  fun needsSuggestionCleanup(
    storedVersion: Int,
    legacyAutoJoinRecorded: Boolean,
    storedNetworkMetadataPresent: Boolean,
    cleanupPending: Boolean,
  ): Boolean = cleanupPending || legacyAutoJoinRecorded ||
    (storedVersion < VERSION && storedNetworkMetadataPresent)

  fun status(
    wifiEnabled: Boolean,
    pinnedNetworkConnected: Boolean,
    cleanupPending: Boolean,
  ): Status = when {
    cleanupPending -> Status.CLEANUP_PENDING
    !wifiEnabled -> Status.WIFI_DISABLED
    pinnedNetworkConnected -> Status.READY
    else -> Status.AWAITING_NETWORK
  }
}
