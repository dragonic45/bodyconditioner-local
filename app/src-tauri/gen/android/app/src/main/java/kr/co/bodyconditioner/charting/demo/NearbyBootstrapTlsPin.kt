package kr.co.bodyconditioner.charting.demo

import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

internal object NearbyBootstrapTlsPin {
  private const val SPKI_PREFIX_BYTES = 8

  fun sslContext(expectedSpkiPrefix: ByteArray): SSLContext {
    require(expectedSpkiPrefix.size == SPKI_PREFIX_BYTES) { "BLUETOOTH_BOOTSTRAP_INVALID" }
    val expectedPrefix = expectedSpkiPrefix.copyOf()
    val trustManager = object : X509TrustManager {
      override fun checkClientTrusted(chain: Array<X509Certificate>?, authType: String?) {
        throw CertificateException("CLIENT_CERTIFICATE_NOT_SUPPORTED")
      }

      override fun checkServerTrusted(chain: Array<X509Certificate>?, authType: String?) {
        val leaf = chain?.firstOrNull() ?: throw CertificateException("FINGERPRINT_MISMATCH")
        leaf.checkValidity()
        val digest = MessageDigest.getInstance("SHA-256").digest(leaf.publicKey.encoded)
        if (!MessageDigest.isEqual(digest.copyOfRange(0, SPKI_PREFIX_BYTES), expectedPrefix)) {
          throw CertificateException("FINGERPRINT_MISMATCH")
        }
      }

      override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }
    return SSLContext.getInstance("TLS").apply {
      init(null, arrayOf<TrustManager>(trustManager), SecureRandom())
    }
  }
}
