package kr.co.bodyconditioner.charting.demo

internal object PairedIdentityPolicy {
  const val RECOVERY_PROFILE_INVALID = "RECOVERY_PROFILE_INVALID"

  fun isComplete(
    endpointPresent: Boolean,
    realmIdPresent: Boolean,
    certificatePresent: Boolean,
    spkiPinPresent: Boolean,
    deviceIdPresent: Boolean,
    signingKeyPresent: Boolean,
  ): Boolean = endpointPresent && realmIdPresent && certificatePresent && spkiPinPresent &&
    deviceIdPresent && signingKeyPresent

  fun recoveryProfileError(signingKeyPresent: Boolean): String? =
    if (signingKeyPresent) null else RECOVERY_PROFILE_INVALID
}
