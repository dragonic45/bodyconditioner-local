package kr.co.bodyconditioner.charting.demo

import java.math.BigDecimal
import java.math.RoundingMode

/** The scalar JSON representation used by the JS hub's sorted-key canonical JSON.
 *
 * Do not use JSONObject.quote/numberToString here: Android escapes '/' whereas
 * the JVM org.json test dependency does not, and Java's shortest-double policy
 * differs from ECMAScript (for example 1e23 and Double.MIN_VALUE).
 */
internal object EcmaCanonicalJson {
  fun quote(value: String): String = buildString(value.length + 2) {
    append('"')
    var index = 0
    while (index < value.length) {
      val char = value[index]
      when (char) {
        '"' -> append("\\\"")
        '\\' -> append("\\\\")
        '\b' -> append("\\b")
        '\u000C' -> append("\\f")
        '\n' -> append("\\n")
        '\r' -> append("\\r")
        '\t' -> append("\\t")
        else -> when {
          char.code < 0x20 -> appendUnicodeEscape(char)
          Character.isHighSurrogate(char) -> {
            if (index + 1 < value.length && Character.isLowSurrogate(value[index + 1])) {
              append(char)
              append(value[++index])
            } else {
              appendUnicodeEscape(char)
            }
          }
          Character.isLowSurrogate(char) -> appendUnicodeEscape(char)
          else -> append(char)
        }
      }
      index += 1
    }
    append('"')
  }

  private fun StringBuilder.appendUnicodeEscape(char: Char) {
    append("\\u")
    append(char.code.toString(16).padStart(4, '0'))
  }

  fun number(value: Number): String {
    // JS JSON has binary64 numbers, even when org.json parses an integer token
    // into a Long/BigInteger/BigDecimal. Convert at this same semantic boundary.
    val binary = value.toDouble()
    require(binary.isFinite()) { "NON_FINITE_NUMBER" }
    if (binary == 0.0) return "0"
    val magnitude = kotlin.math.abs(binary)
    if (magnitude <= 9007199254740991.0 && magnitude == kotlin.math.floor(magnitude)) {
      return binary.toLong().toString()
    }

    // ECMAScript Number::toString, radix 10: find the fewest significant
    // decimal digits that round to this binary64. For that precision use the
    // closest decimal; at an exact tie use an even significand. Decimal grids
    // are nested, so a bounded binary search needs at most five probes.
    // BigDecimal(double), unlike valueOf(double), retains the exact binary value.
    val exact = BigDecimal(magnitude)
    val exponent = exact.precision() - exact.scale() - 1
    var lowerPrecision = 1
    var upperPrecision = 17
    while (lowerPrecision < upperPrecision) {
      val precision = (lowerPrecision + upperPrecision) / 2
      if (candidate(exact, exponent, precision, magnitude) == null) {
        lowerPrecision = precision + 1
      } else {
        upperPrecision = precision
      }
    }
    val shortest = requireNotNull(candidate(exact, exponent, lowerPrecision, magnitude)) {
      "NUMBER_ROUNDTRIP_FAILED"
    }.stripTrailingZeros()
    val digits = shortest.unscaledValue().toString()
    val decimalPosition = digits.length - shortest.scale()
    val unsigned = when {
      decimalPosition in 1..21 -> {
        if (decimalPosition >= digits.length) digits + "0".repeat(decimalPosition - digits.length)
        else digits.substring(0, decimalPosition) + "." + digits.substring(decimalPosition)
      }
      decimalPosition in -5..0 -> "0." + "0".repeat(-decimalPosition) + digits
      else -> {
        val fraction = if (digits.length == 1) "" else "." + digits.substring(1)
        val power = decimalPosition - 1
        digits[0] + fraction + "e" + (if (power >= 0) "+" else "") + power
      }
    }
    return if (binary < 0) "-$unsigned" else unsigned
  }

  private fun candidate(exact: BigDecimal, exponent: Int, precision: Int, binary: Double): BigDecimal? {
    val scale = precision - 1 - exponent
    val floor = exact.setScale(scale, RoundingMode.FLOOR)
    val ceiling = exact.setScale(scale, RoundingMode.CEILING)
    val floorMatches = floor.toDouble() == binary
    val ceilingMatches = ceiling.toDouble() == binary
    if (!floorMatches) return if (ceilingMatches) ceiling else null
    if (!ceilingMatches) return floor
    return when (exact.subtract(floor).compareTo(ceiling.subtract(exact))) {
      -1 -> floor
      1 -> ceiling
      else -> if (!floor.unscaledValue().testBit(0)) floor else ceiling
    }
  }
}
