package kr.co.bodyconditioner.charting.demo

internal object ConsultationRecordingSyncQueue {
  data class Result<R>(
    val completed: List<R>,
    val reviewRequired: List<R>,
  )

  fun <T, R> run(
    items: Iterable<T>,
    attempt: (T) -> R,
    errorCode: (Exception) -> String,
    retainForReview: (T) -> R,
  ): Result<R> {
    val completed = mutableListOf<R>()
    val reviewRequired = mutableListOf<R>()
    items.forEach { item ->
      try {
        completed += attempt(item)
      } catch (error: Exception) {
        if (errorCode(error) != "AUTHOR_AUTHORIZATION_REVIEW_REQUIRED") throw error
        reviewRequired += retainForReview(item)
      }
    }
    return Result(completed, reviewRequired)
  }
}
