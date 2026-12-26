package kr.co.bodyconditioner.charting.demo

import android.content.Context
import java.util.concurrent.CopyOnWriteArraySet

internal class CustomerSignatureHandoffStore private constructor(context: Context) {
  private val preferences = context.getSharedPreferences("customer-signature-handoff-v1", Context.MODE_PRIVATE)
  private val listeners = CopyOnWriteArraySet<() -> Unit>()
  val policy = CustomerSignatureHandoffPolicy(object : CustomerSignatureHandoffPolicy.Persistence {
    override fun read(): String? = preferences.getString("binding", null)
    override fun commit(value: String?): Boolean {
      if (preferences.getString("binding", null) == value) return true
      val saved = preferences.edit().apply { if (value == null) remove("binding") else putString("binding", value) }.commit()
      if (saved) listeners.forEach { it() }
      return saved
    }
  })
  fun active() = policy.active()
  fun listen(listener: () -> Unit) { listeners.add(listener) }
  fun unlisten(listener: () -> Unit) { listeners.remove(listener) }
  companion object {
    @Volatile private var instance: CustomerSignatureHandoffStore? = null
    fun get(context: Context): CustomerSignatureHandoffStore = instance ?: synchronized(this) {
      instance ?: CustomerSignatureHandoffStore(context.applicationContext).also { instance = it }
    }
  }
}
