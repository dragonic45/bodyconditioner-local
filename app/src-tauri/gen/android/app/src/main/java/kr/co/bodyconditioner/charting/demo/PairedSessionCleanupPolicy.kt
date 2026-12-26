package kr.co.bodyconditioner.charting.demo

internal object PairedSessionCleanupPolicy {
  enum class Kind(val wireValue: String) {
    CONFIRMED_UNPAIR("confirmed_unpair"),
    LEGACY_POLICY("legacy_policy"),
  }

  data class SuggestionCleanupResult(
    val complete: Boolean,
    val removalStatus: Int?,
    val appOwnedSuggestionCount: Int?,
  )

  fun cleanupKind(
    networkCleanupPending: Boolean,
    policySuggestionCleanupPending: Boolean,
  ): Kind? = when {
    networkCleanupPending -> Kind.CONFIRMED_UNPAIR
    policySuggestionCleanupPending -> Kind.LEGACY_POLICY
    else -> null
  }

  fun authenticationEntryAllowed(networkCleanupPending: Boolean): Boolean = !networkCleanupPending

  fun networkPathAllowed(
    policySuggestionCleanupPending: Boolean,
    requestsNewStoreNetwork: Boolean,
  ): Boolean = !policySuggestionCleanupPending || !requestsNewStoreNetwork

  fun attemptSuggestionCleanup(
    inventoryReadSupported: Boolean,
    successStatus: Int,
    removeAll: () -> Int,
    readAppOwnedSuggestionCount: () -> Int,
  ): SuggestionCleanupResult {
    val removalStatus = runCatching(removeAll).getOrNull()
    if (removalStatus == successStatus) {
      return SuggestionCleanupResult(
        complete = true,
        removalStatus = removalStatus,
        appOwnedSuggestionCount = null,
      )
    }
    if (!inventoryReadSupported) {
      return SuggestionCleanupResult(
        complete = false,
        removalStatus = removalStatus,
        appOwnedSuggestionCount = null,
      )
    }
    val remaining = runCatching(readAppOwnedSuggestionCount).getOrNull()
      ?: return SuggestionCleanupResult(
        complete = false,
        removalStatus = removalStatus,
        appOwnedSuggestionCount = null,
      )
    return SuggestionCleanupResult(
      complete = remaining == 0,
      removalStatus = removalStatus,
      appOwnedSuggestionCount = remaining,
    )
  }
}
