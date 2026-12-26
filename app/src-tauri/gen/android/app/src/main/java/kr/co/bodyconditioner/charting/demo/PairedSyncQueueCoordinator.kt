package kr.co.bodyconditioner.charting.demo

import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

internal class PairedSyncQueueCoordinator private constructor(
  private val context: Context,
  private val store: PairedSyncQueueStore,
  private val benefits: BenefitSyncQueueStore = BenefitSyncQueueStore(context),
  private val appointments: AppointmentSyncQueueStore = AppointmentSyncQueueStore(context),
) {
  enum class TriggerSource {
    ENQUEUE,
    FOREGROUND_SERVICE,
    JOB,
    MANUAL,
    AUTH_RESTORED,
    WIDGET,
  }

  data class Trigger(
    val source: TriggerSource,
    val allowStoreNetworkSwitch: Boolean = false,
  )

  enum class DrainResult {
    IDLE,
    COMPLETED,
    AWAITING_NETWORK,
    AWAITING_AUTH,
    REVIEW_REQUIRED,
  }

  fun interface DrainDispatcher {
    /** Must hand the drain to PairedHubPlugin's existing single network executor. */
    fun dispatch(trigger: Trigger, completion: (DrainResult) -> Unit): Boolean
  }

  interface Transport {
    val currentScope: PairedSyncQueueStore.QueueScope
    fun push(batch: PairedSyncQueueStore.PendingBatch): PushResult
  }

  sealed class PushResult {
    data class Success(val response: JSONObject, val commitFence: ((() -> Unit) -> Unit)? = null) : PushResult()
    data class Failure(val errorCode: String) : PushResult()
  }

  @Volatile private var dispatcher: DrainDispatcher? = null
  @Volatile private var activeScope: PairedSyncQueueStore.QueueScope? = null

  fun attachDispatcher(value: DrainDispatcher) {
    dispatcher = value
  }

  fun activateScope(scope: PairedSyncQueueStore.QueueScope) {
    activeScope = scope
  }

  fun detachDispatcher(value: DrainDispatcher) {
    if (dispatcher === value) dispatcher = null
  }

  fun enqueue(operations: JSONArray, lastPulledServerSeq: Long): JSONObject {
    operations.optJSONObject(0)?.let { operation ->
      val payload = operation.optJSONObject("payload")
      activeScope = PairedSyncQueueStore.QueueScope(
        operation.optString("realmId"),
        operation.optString("deviceId"),
        payload?.optString("storeId", PairedHubProtocol.DEFAULT_STORE_ID)
          ?: PairedHubProtocol.DEFAULT_STORE_ID,
      )
    }
    val result = store.enqueue(operations, lastPulledServerSeq)
    scheduleRetryJob()
    requestDrain(Trigger(TriggerSource.ENQUEUE), launchForegroundService = true)
    return result
  }

  fun status(scope: PairedSyncQueueStore.QueueScope? = null): JSONObject {
    if (scope != null) activeScope = scope
    return store.status(scope)
  }

  fun observeStoredFormat(): JSONObject = store.observeStoredFormat()

  fun results(scope: PairedSyncQueueStore.QueueScope? = null): JSONObject {
    if (scope != null) activeScope = scope
    return store.results(scope)
  }

  fun customerDeviceReports(scope: PairedSyncQueueStore.QueueScope): JSONArray = benefits.withCustomerCopyInspection {
    store.customerDeviceReports(scope, it)
  }
  fun acceptCustomerDeviceResponse(scope: PairedSyncQueueStore.QueueScope, response: JSONObject, sentReports: JSONArray): Boolean =
    benefits.withCustomerCopyInspection { store.acceptCustomerDeviceResponse(scope, response, sentReports, it) }

  fun acknowledge(receiptIds: JSONArray): JSONObject {
    val result = store.acknowledge(receiptIds)
    scheduleRetryJob()
    return result
  }

  fun retry(allowStoreNetworkSwitch: Boolean): JSONObject {
    store.retry(activeScope)
    activeScope?.let { benefits.retry(it.toJson()) }
    activeScope?.let { appointments.retry(it.toJson()) }
    scheduleRetryJob()
    val requested = requestDrain(
      Trigger(TriggerSource.MANUAL, allowStoreNetworkSwitch),
      launchForegroundService = true,
    )
    return JSONObject()
      .put("requested", requested)
      .put("queueStatus", store.status(activeScope))
  }

  fun authenticationRestored(): Boolean {
    runCatching { AppointmentWidgetRefreshJob.schedule(context) }
    store.retry(activeScope)
    activeScope?.let { benefits.retry(it.toJson()) }
    activeScope?.let { appointments.retry(it.toJson()) }
    scheduleRetryJob()
    return requestDrain(Trigger(TriggerSource.AUTH_RESTORED), launchForegroundService = false)
  }

  fun pauseForAuthBoundary(errorCode: String): JSONObject {
    AppointmentWidgetRefreshJob.cancel(context)
    val status = store.pauseForAuthBoundary(errorCode)
    benefits.pause(errorCode)
    appointments.pause(errorCode)
    cancelRetryJob()
    return status
  }

  fun beginAuthorityRecovery(
    scope: PairedSyncQueueStore.QueueScope,
    authorityInstanceId: String,
    recoveryRegistrationId: String,
  ): JSONObject {
    activeScope = scope
    AppointmentWidgetRefreshJob.cancel(context)
    cancelRetryJob()
    benefits.pause("BENEFIT_SESSION_CHANGED")
    appointments.pause("BENEFIT_SESSION_CHANGED")
    return store.beginAuthorityRecovery(scope, authorityInstanceId, recoveryRegistrationId)
  }

  fun requestDrain(
    trigger: Trigger,
    launchForegroundService: Boolean = false,
    completion: ((DrainResult) -> Unit)? = null,
  ): Boolean {
    val continuation = if (launchForegroundService) PairedSyncForegroundService.begin(context) else null
    val current = dispatcher
    if (current == null) {
      PairedSyncForegroundService.finish(context, continuation)
      return false
    }
    val accepted = try {
      current.dispatch(trigger) { result ->
        PairedSyncForegroundService.finish(context, continuation)
        // Re-scheduling the same job ID while JobService is running stops that
        // job immediately. Its callback owns jobFinished(needsReschedule).
        if (trigger.source != TriggerSource.JOB) runCatching { scheduleRetryJob() }
        runCatching { completion?.invoke(result) }
      }
    } catch (_: Exception) {
      false
    }
    if (!accepted) {
      PairedSyncForegroundService.finish(context, continuation)
    }
    return accepted
  }

  /** Called only from the plugin-owned single network executor. */
  fun drainOnce(transport: Transport): DrainResult {
    activeScope = transport.currentScope
    val batch = store.beginBatch(transport.currentScope) ?: return DrainResult.IDLE
    val pushResult = try {
      transport.push(batch)
    } catch (error: Exception) {
      PushResult.Failure(error.message?.takeIf { it.isNotBlank() } ?: "SYNC_PUSH_FAILED")
    }
    return when (pushResult) {
      is PushResult.Success -> {
        try {
          store.complete(batch, pushResult.response, pushResult.commitFence)
          DrainResult.COMPLETED
        } catch (_: QueueSessionChangedException) {
          // Logout/reconnection owns the queue transition. Do not overwrite it
          // with this stale response or a failure update from the old session.
          DrainResult.AWAITING_AUTH
        } catch (error: QueueStoreException) {
          store.fail(batch, error.codeName)
          DrainResult.REVIEW_REQUIRED
        }
      }
      is PushResult.Failure -> {
        store.fail(batch, pushResult.errorCode)
        when (PairedSyncQueuePolicy.failureDisposition(pushResult.errorCode)) {
          PairedSyncQueuePolicy.FailureDisposition.RETRY_NETWORK -> DrainResult.AWAITING_NETWORK
          PairedSyncQueuePolicy.FailureDisposition.WAIT_FOR_AUTH -> DrainResult.AWAITING_AUTH
          PairedSyncQueuePolicy.FailureDisposition.REQUIRE_REVIEW -> DrainResult.REVIEW_REQUIRED
        }
      }
    }
  }

  fun enqueueBenefit(input: JSONObject): JSONObject {
    val scope = input.getJSONObject("expected")
    val queueScope = PairedSyncQueueStore.QueueScope(scope.getString("realmId"), scope.getString("deviceId"), scope.getString("storeId"))
    activeScope = queueScope
    val result = benefits.enqueue(input) { store.rejectFinancialReintroduced(queueScope, it) }
    scheduleRetryJob()
    requestDrain(Trigger(TriggerSource.ENQUEUE), launchForegroundService = true)
    return result
  }

  fun benefitQueue(scope: PairedSyncQueueStore.QueueScope, action: String, ack: JSONObject?): JSONObject {
    activeScope = scope
    return when (action) {
      "status" -> benefits.status(scope.toJson())
      "results" -> benefits.results(scope.toJson())
      "acknowledge" -> benefits.acknowledge(scope.toJson(), requireNotNull(ack)) { store.customerDeviceReports(scope, it) }.also { scheduleRetryJob() }
      "retry" -> {
        benefits.retry(scope.toJson()); scheduleRetryJob()
        requestDrain(Trigger(TriggerSource.MANUAL), launchForegroundService = true)
        benefits.status(scope.toJson())
      }
      else -> throw IllegalArgumentException("INVALID_BENEFIT_REQUEST")
    }
  }

  /** The same bounded job/executor serves both queues. Chart/customer goes first. */
  fun drainBenefit(scope: PairedSyncQueueStore.QueueScope, exchange: (BenefitSyncQueueStore.Pending) -> JSONObject): DrainResult {
    activeScope = scope
    var result = DrainResult.IDLE
    repeat(8) {
      val batch = benefits.begin(scope.toJson()) ?: return result
      try { benefits.complete(batch, exchange(batch)); result = DrainResult.COMPLETED }
      catch (error: Exception) {
        val code = PairedHubProtocol.queuedErrorCode(error.message ?: "") ?: "BENEFIT_EXCHANGE_FAILED"
        benefits.fail(batch, code)
        return when (BenefitSyncQueueStore.disposition(code)) {
          "auth" -> DrainResult.AWAITING_AUTH
          "review" -> DrainResult.REVIEW_REQUIRED
          else -> DrainResult.AWAITING_NETWORK
        }
      }
    }
    return result
  }

  fun enqueueAppointment(input: JSONObject): JSONObject {
    val scope = input.getJSONObject("expected")
    activeScope = PairedSyncQueueStore.QueueScope(scope.getString("realmId"), scope.getString("deviceId"), scope.getString("storeId"))
    val result = appointments.enqueue(input)
    scheduleRetryJob(); requestDrain(Trigger(TriggerSource.ENQUEUE), launchForegroundService = true)
    return result
  }

  fun appointmentQueue(scope: PairedSyncQueueStore.QueueScope, action: String, ack: JSONObject?): JSONObject {
    activeScope = scope
    return when (action) {
      "status" -> appointments.status(scope.toJson())
      "results" -> appointments.results(scope.toJson())
      "acknowledge" -> appointments.acknowledge(scope.toJson(), requireNotNull(ack)).also { scheduleRetryJob() }
      "retry" -> {
        appointments.retry(scope.toJson()); scheduleRetryJob()
        requestDrain(Trigger(TriggerSource.MANUAL), launchForegroundService = true)
        appointments.status(scope.toJson())
      }
      else -> throw IllegalArgumentException("INVALID_APPOINTMENT_REQUEST")
    }
  }

  fun drainAppointment(scope: PairedSyncQueueStore.QueueScope, exchange: (AppointmentSyncQueueStore.Pending) -> JSONObject): DrainResult {
    activeScope = scope
    var result = DrainResult.IDLE
    repeat(4) {
      val batch = appointments.begin(scope.toJson()) ?: return result
      try {
        appointments.complete(batch, exchange(batch)); result = DrainResult.COMPLETED
        runCatching { AppointmentWidgetProvider.markReceived(context) }
      } catch (error: Exception) {
        val code = PairedHubProtocol.queuedErrorCode(error.message ?: "") ?: "APPOINTMENT_EXCHANGE_FAILED"
        appointments.fail(batch, code)
        return when (AppointmentSyncQueueStore.disposition(code)) {
          "auth" -> DrainResult.AWAITING_AUTH
          "review" -> DrainResult.REVIEW_REQUIRED
          else -> DrainResult.AWAITING_NETWORK
        }
      }
    }
    return result
  }

  fun noteJobAttempt(): JSONObject { benefits.noteJobAttempt(); appointments.noteJobAttempt(); return store.incrementJobAttempt() }

  fun shouldRescheduleJob(): Boolean = store.status(activeScope).optBoolean("retryScheduled", false)
    || activeScope?.let { benefits.status(it.toJson()).optBoolean("retryScheduled", false) } == true
    || activeScope?.let { appointments.status(it.toJson()).optBoolean("retryScheduled", false) } == true

  fun scheduleRetryJob(): Boolean {
    if (!shouldRescheduleJob()) {
      cancelRetryJob()
      return false
    }
    val scheduler = context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler
    val job = JobInfo.Builder(JOB_ID, ComponentName(context, PairedSyncQueueJobService::class.java))
      // The hub may be reachable on a local-only Wi-Fi Network without INTERNET.
      // Do not impose NETWORK_TYPE_ANY and accidentally exclude that route.
      .setRequiresBatteryNotLow(true)
      .setMinimumLatency(PairedSyncQueuePolicy.INITIAL_BACKOFF_MS)
      .setBackoffCriteria(
        PairedSyncQueuePolicy.INITIAL_BACKOFF_MS,
        JobInfo.BACKOFF_POLICY_EXPONENTIAL,
      )
      // Deliberately not persisted across reboot. Power-off/permanent execution
      // is out of scope; app/plugin initialization schedules the durable queue again.
      .build()
    return scheduler.schedule(job) == JobScheduler.RESULT_SUCCESS
  }

  fun cancelRetryJob() {
    val scheduler = context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler
    scheduler.cancel(JOB_ID)
  }

  companion object {
    private const val JOB_ID = 43184
    @Volatile private var instance: PairedSyncQueueCoordinator? = null

    fun get(context: Context): PairedSyncQueueCoordinator {
      // Jobs and widget callbacks may arrive before the plugin is initialized.
      check(!AssignedChartVault.isAssignedPackage(context.packageName)) { "ASSIGNED_SCOPE_REQUIRED" }
      return instance ?: synchronized(this) {
        instance ?: PairedSyncQueueCoordinator(
          context.applicationContext,
          PairedSyncQueueStore(context.applicationContext),
        ).also { instance = it }
      }
    }

    internal fun forTest(context: Context, store: PairedSyncQueueStore): PairedSyncQueueCoordinator {
      return PairedSyncQueueCoordinator(context, store)
    }
  }
}

internal class QueueSessionChangedException(cause: Throwable) : Exception("AUTH_SESSION_SUPERSEDED", cause)
