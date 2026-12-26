package kr.co.bodyconditioner.charting.demo

internal object StoreNetworkSuggestionPolicy {
  enum class AddDecision {
    INSTALLED,
    DUPLICATE_REQUIRES_CLEANUP,
    REJECTED,
  }

  fun removalSucceeded(status: Int, successStatus: Int): Boolean = status == successStatus

  fun additionDecision(status: Int, successStatus: Int, duplicateStatus: Int): AddDecision = when (status) {
    successStatus -> AddDecision.INSTALLED
    duplicateStatus -> AddDecision.DUPLICATE_REQUIRES_CLEANUP
    else -> AddDecision.REJECTED
  }
}
