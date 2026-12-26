package kr.co.bodyconditioner.charting.demo

import org.json.JSONObject

/** Display metadata only; never used as a device identity or permission. */
internal object PairedDevicePresentation {
  fun kind(smallestWidthDp:Int,foldable:Boolean)=if(smallestWidthDp>=600&&!foldable) "tablet" else "phone"
  private fun clean(value:String)=value.replace(Regex("[\\p{Cntrl}]")," ").trim().take(80).ifBlank { "Android" }
  fun label(manufacturer:String,model:String):String {
    val brand=clean(manufacturer);val name=clean(model)
    return if(name.startsWith(brand,true)) name else "$brand $name"
  }
  fun json(manufacturer:String,model:String,smallestWidthDp:Int,foldable:Boolean)=JSONObject()
    .put("manufacturer",clean(manufacturer)).put("model",clean(model)).put("kind",kind(smallestWidthDp,foldable))
}
