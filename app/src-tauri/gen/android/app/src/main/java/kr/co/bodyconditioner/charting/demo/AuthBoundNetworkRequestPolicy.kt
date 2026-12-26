package kr.co.bodyconditioner.charting.demo

internal object AuthBoundNetworkRequestPolicy {
  data class Fence(
    val generation: Long,
    val realmId: String,
    val deviceId: String,
    val storeId: String,
    val actorId: String,
    val authGrantId: String,
  )

  fun mayCaptureAfterGrantResolution(
    initialGeneration: Long,
    currentGeneration: Long,
  ): Boolean = initialGeneration == currentGeneration

  fun isCurrent(
    fence: Fence,
    currentGeneration: Long,
    currentRealmId: String,
    currentDeviceId: String,
    currentStoreId: String,
    currentActorId: String?,
    currentAuthGrantId: String?,
    currentGrantExpired: Boolean,
    authenticationEntryAllowed: Boolean,
  ): Boolean = authenticationEntryAllowed && !currentGrantExpired &&
    fence.generation == currentGeneration &&
    fence.realmId == currentRealmId &&
    fence.deviceId == currentDeviceId &&
    fence.storeId == currentStoreId &&
    fence.actorId == currentActorId &&
    fence.authGrantId == currentAuthGrantId
}
