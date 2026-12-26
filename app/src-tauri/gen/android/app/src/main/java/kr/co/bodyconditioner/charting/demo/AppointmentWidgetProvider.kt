package kr.co.bodyconditioner.charting.demo

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.atomic.AtomicReference

class AppointmentWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) { render(context, manager, ids); AppointmentWidgetRefreshJob.schedule(context) }
  override fun onDisabled(context: Context) { AppointmentWidgetRefreshJob.cancel(context) }
  override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, appWidgetId: Int, newOptions: Bundle) = render(context, manager, intArrayOf(appWidgetId))
  companion object {
    const val OPEN_ACTION = "kr.co.bodyconditioner.OPEN_APPOINTMENTS"
    private val navigationPending = AtomicReference<JSONObject?>(null)
    private const val PREFS = "appointment_widget_summary"
    private val zone = ZoneId.of("Asia/Seoul")

    fun acceptNavigation(intent: Intent?) {
      if (intent?.action != OPEN_ACTION) return
      val date = runCatching { LocalDate.parse(intent.getStringExtra("date")) }.getOrDefault(LocalDate.now(zone))
      if (date.year !in 2000..2199) return
      navigationPending.set(JSONObject().put("open", true).put("date", date.toString())
        .put("action", if (intent.getStringExtra("mode") == "create") "create" else "view"))
    }
    fun consumeNavigation(): JSONObject = navigationPending.getAndSet(null) ?: JSONObject().put("open", false)

    fun publish(context: Context, input: JSONObject) {
      val days = input.getJSONArray("days")
      require(days.length() in 1..63) { "INVALID_REQUEST" }
      val summary = JSONArray(); val seen = mutableSetOf<String>()
      for (i in 0 until days.length()) {
        val row = days.getJSONObject(i); val day = LocalDate.parse(row.getString("date")); val count = row.getInt("count")
        require(day.year in 2000..2199 && seen.add(day.toString()) && count in 0..10000) { "INVALID_REQUEST" }
        // Only dates/counts persist on the launcher. All editing goes through
        // the authenticated app; no customer names or record IDs are cached.
        summary.put(JSONObject().put("date", day.toString()).put("count", count))
      }
      val pending = input.optInt("pending", 0); val review = input.optInt("review", 0)
      require(pending in 0..100000 && review in 0..100000) { "INVALID_REQUEST" }
      check(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("days", summary.toString())
        .putInt("pending", pending).putInt("review", review).putBoolean("received", false).putString("basis", "local").putLong("savedAt", System.currentTimeMillis()).commit())
      refresh(context)
    }
    fun publishPcSummary(context: Context, summary: JSONObject) {
      require(summary.optString("basis") == "pc-only") { "INVALID_APPOINTMENT_RESPONSE" }
      val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      if (prefs.getInt("pending", 0) > 0 || prefs.getInt("review", 0) > 0) { markReceived(context); return }
      publish(context, JSONObject().put("days", summary.getJSONArray("days")).put("pending", 0).put("review", 0))
      check(prefs.edit().putString("basis", "pc").commit()); refresh(context)
    }
    fun markReceived(context: Context) {
      // Received transport data has not yet been reconciled with local edits.
      // Keep the last known counts and explicitly flag freshness, never replace
      // them with a PC-only count which would omit pending local appointments.
      check(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("received", true).commit())
      refresh(context)
    }
    fun clear(context: Context) {
      AppointmentWidgetRefreshJob.cancel(context)
      context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().commit()
      navigationPending.set(null); refresh(context)
    }
    fun refresh(context: Context) {
      val manager = AppWidgetManager.getInstance(context)
      render(context, manager, manager.getAppWidgetIds(ComponentName(context, AppointmentWidgetProvider::class.java)))
    }
    private fun open(context: Context, widgetId: Int, date: LocalDate, mode: String = "view"): PendingIntent {
      val intent = Intent(context, MainActivity::class.java).setAction(OPEN_ACTION)
        .setData(Uri.parse("bc-widget://calendar/$widgetId/$date/$mode"))
        .putExtra("date", date.toString()).putExtra("mode", mode)
        .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      return PendingIntent.getActivity(context, widgetId, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }
    private fun render(context: Context, manager: AppWidgetManager, ids: IntArray) {
      val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val days = runCatching { JSONArray(prefs.getString("days", "[]")) }.getOrDefault(JSONArray())
      val counts = (0 until days.length()).associate { days.getJSONObject(it).getString("date") to days.getJSONObject(it).getInt("count") }
      val today = LocalDate.now(zone)
      for (widgetId in ids) {
        val options = manager.getAppWidgetOptions(widgetId)
        val monthly = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 250) >= 360
        val first = if (monthly) today.withDayOfMonth(1) else today
        val start = first.minusDays((first.dayOfWeek.value - 1).toLong())
        val view = RemoteViews(context.packageName, R.layout.appointment_widget)
        view.setTextViewText(R.id.appointment_widget_title, if (monthly) "${today.year}년 ${today.monthValue}월 예약" else "${start.monthValue}/${start.dayOfMonth}부터 · 2주 예약")
        view.removeAllViews(R.id.appointment_widget_days)
        val cells = intArrayOf(R.id.appointment_day_0, R.id.appointment_day_1, R.id.appointment_day_2, R.id.appointment_day_3, R.id.appointment_day_4, R.id.appointment_day_5, R.id.appointment_day_6)
        repeat(if (monthly) 6 else 2) { week ->
          val row = RemoteViews(context.packageName, R.layout.appointment_widget_week)
          cells.forEachIndexed { column, id ->
            val date = start.plusDays((week * 7 + column).toLong()); val count = counts[date.toString()]
            row.setTextViewText(id, "${date.dayOfMonth}\n${if (count == null) "—" else "${count}건"}")
            row.setTextColor(id, Color.parseColor(if (date == today) "#8ED1FF" else if (monthly && date.month != today.month) "#98AAC3" else "#FFFFFF"))
            row.setContentDescription(id, "$date 예약 ${if (count == null) "확인 필요" else "${count}건"}, 날짜 열기")
            row.setOnClickPendingIntent(id, open(context, widgetId, date))
          }
          view.addView(R.id.appointment_widget_days, row)
        }
        val savedAt = prefs.getLong("savedAt", 0)
        val stamp = java.text.SimpleDateFormat("MM/dd HH:mm", java.util.Locale.KOREA).apply { timeZone = java.util.TimeZone.getTimeZone(zone) }.format(java.util.Date(savedAt))
        val attention = when { prefs.getBoolean("received", false) -> " · 새 결과 도착, 앱에서 확인"; prefs.getInt("review", 0) > 0 -> " · 확인 ${prefs.getInt("review", 0)}건"; prefs.getInt("pending", 0) > 0 -> " · 전달 대기 ${prefs.getInt("pending", 0)}건"; else -> "" }
        val basis = if (prefs.getString("basis", "local") == "pc") "PC 예약 수 · 기기 새 기록은 앱에서 확인" else "기기 기록"
        view.setTextViewText(R.id.appointment_widget_status, if (savedAt == 0L) "앱을 열어 예약을 확인해주세요." else "$stamp $basis$attention")
        view.setViewVisibility(R.id.appointment_widget_empty, if (savedAt == 0L) View.VISIBLE else View.GONE)
        view.setOnClickPendingIntent(R.id.appointment_widget_root, open(context, widgetId, today))
        view.setOnClickPendingIntent(R.id.appointment_widget_add, open(context, widgetId, today, "create"))
        manager.updateAppWidget(widgetId, view)
      }
    }
  }
}
