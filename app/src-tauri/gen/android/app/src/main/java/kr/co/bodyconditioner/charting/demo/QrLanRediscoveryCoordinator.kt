package kr.co.bodyconditioner.charting.demo

internal object QrLanRediscoveryPolicy {
  private const val HUB_UNREACHABLE = "HUB_UNREACHABLE"

  fun shouldRediscoverDirectFailure(errorCode: String?): Boolean = errorCode == HUB_UNREACHABLE
}

internal object QrLanRediscoveryCoordinator {
  fun <T> connect(
    directConnect: () -> T,
    directErrorCode: (Exception) -> String?,
    rediscoverAndConnect: () -> T?,
  ): T {
    return try {
      directConnect()
    } catch (directError: Exception) {
      if (!QrLanRediscoveryPolicy.shouldRediscoverDirectFailure(directErrorCode(directError))) {
        throw directError
      }
      rediscoverAndConnect() ?: throw directError
    }
  }
}
