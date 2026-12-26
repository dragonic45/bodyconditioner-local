package kr.co.bodyconditioner.charting.demo

import java.io.IOException

/** Only the paired central-login route uses this delivery boundary. */
internal object CentralLoginRequestPolicy {
  const val PATH = "/auth/v1/central-login"
  const val CONNECT_TIMEOUT_MILLIS = 5_000
  const val READ_TIMEOUT_MILLIS = 20_000

  class DeliveryFailure(val bodyMayHaveBeenSent: Boolean, cause: Exception) : IOException(cause.message, cause)
  class ResponseUnconfirmed(cause: Exception) : IOException("HQ_AUTH_RESPONSE_UNCONFIRMED", cause)

  fun <Target, Result> send(initial: Target, attempt: (Target) -> Result,
    canRediscover: (Exception) -> Boolean, rediscover: () -> Target?, assertCurrent: () -> Unit = {}): Result {
    fun once(target: Target): Result = try {
      assertCurrent()
      attempt(target)
    } catch (error: DeliveryFailure) {
      if (error.bodyMayHaveBeenSent) throw ResponseUnconfirmed(error)
      throw error
    }
    return try {
      once(initial)
    } catch (error: Exception) {
      // A read timeout or a failed write is not evidence that the PC rejected
      // the request. Let the existing UI observe status; never re-sign/replay it.
      if (error is ResponseUnconfirmed || error !is DeliveryFailure || !canRediscover(error)) throw error
      val found = rediscover() ?: throw error
      once(found)
    }
  }
}
