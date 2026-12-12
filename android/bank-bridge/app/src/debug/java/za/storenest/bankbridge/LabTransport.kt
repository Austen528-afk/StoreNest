package za.storenest.bankbridge

import android.util.Base64
import com.google.gson.Strictness
import com.google.gson.stream.JsonReader
import com.google.gson.stream.JsonToken
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.StringReader
import java.net.Proxy
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateFactory
import java.time.Instant
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.UUID
import java.util.concurrent.TimeUnit
import javax.net.ssl.*

data class UploadResult(val state: String, val reason: String? = null, val receipt: String? = null, val delayMs: Long = 0)

object LabTransport {
    val enabled get() = BuildConfig.LAB_CERT.isNotEmpty()
    private const val ORIGIN = "https://127.0.0.1:54335/api/bank-bridge/v1"
    private val json = "application/json".toMediaType()
    private val client by lazy {
        check(enabled)
        val cert = CertificateFactory.getInstance("X.509")
            .generateCertificate(Base64.decode(BuildConfig.LAB_CERT, Base64.DEFAULT).inputStream())
        val trust = KeyStore.getInstance(KeyStore.getDefaultType()).apply { load(null); setCertificateEntry("lab", cert) }
        val manager = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(trust) }
            .trustManagers.filterIsInstance<X509TrustManager>().single()
        val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(manager), null) }
        OkHttpClient.Builder().sslSocketFactory(tls.socketFactory, manager).proxy(Proxy.NO_PROXY)
            .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
            .connectTimeout(5, TimeUnit.SECONDS).readTimeout(8, TimeUnit.SECONDS).callTimeout(12, TimeUnit.SECONDS).build()
    }
    private fun digest(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    private fun receipt(response: Response, row: UploadRow): String {
        require(response.handshake != null && response.header("Content-Type")?.substringBefore(";") == "application/json")
        val source = requireNotNull(response.body).source()
        require(!source.request(1025))
        val fields = mutableMapOf<String,String>()
        JsonReader(StringReader(source.readUtf8())).use { reader ->
            reader.strictness = Strictness.STRICT
            reader.beginObject()
            while (reader.hasNext()) {
                val key = reader.nextName()
                require(key !in fields && reader.peek() == JsonToken.STRING)
                fields[key] = reader.nextString()
            }
            reader.endObject()
            require(reader.peek() == JsonToken.END_DOCUMENT)
        }
        require(fields.keys == setOf("receipt","evidence_id","body_sha256","provenance"))
        require(fields["evidence_id"] == row.id && fields["body_sha256"] == digest(row.bytes) &&
            fields["provenance"] == "synthetic_unverified")
        val value = fields.getValue("receipt")
        val uuid = UUID.fromString(value)
        require(uuid.version() == 4 && uuid.variant() == 2 && uuid.toString() == value)
        return value
    }
    private fun retryAfter(value: String?): Long {
        val seconds = value?.toLongOrNull()?.coerceIn(0, Long.MAX_VALUE / 2000)
        if (seconds != null) return seconds * 1000
        return runCatching { (ZonedDateTime.parse(value, DateTimeFormatter.RFC_1123_DATE_TIME)
            .toInstant().toEpochMilli() - System.currentTimeMillis()).coerceAtLeast(0) }.getOrDefault(0)
    }
    fun upload(row: UploadRow, binding: Enrollment): UploadResult {
        if (DeviceIdentity.fingerprint() != binding.fingerprint) return UploadResult("auth_review","key_changed")
        val evidence = SyntheticEvidence.validate(row.bytes.toString(Charsets.UTF_8))
        require(evidence.id == row.id && row.bytes.contentEquals(evidence.body.toByteArray(Charsets.UTF_8)))
        val builder = Request.Builder().url("$ORIGIN/evidence").post(row.bytes.toRequestBody(json))
        SyntheticSigner.headers(binding.device, evidence, row.bytes).forEach { (k,v) -> builder.header(k,v) }
        client.newCall(builder.build()).execute().use { response ->
            return when (response.code) {
                200, 202 -> try { UploadResult("acknowledged",receipt=receipt(response,row)) }
                    catch (_: IllegalArgumentException) { UploadResult("quarantined","invalid_receipt") }
                    catch (_: IllegalStateException) { UploadResult("quarantined","invalid_receipt") }
                    catch (_: com.google.gson.stream.MalformedJsonException) { UploadResult("quarantined","invalid_receipt") }
                401, 403 -> UploadResult("auth_review","authentication")
                409 -> UploadResult("quarantined","evidence_conflict")
                429 -> UploadResult("retry","rate_limit",delayMs=retryAfter(response.header("Retry-After")))
                503 -> UploadResult("retry","storage_unavailable",delayMs=retryAfter(response.header("Retry-After")))
                in 500..599, 408 -> UploadResult("retry","receiver_unavailable")
                else -> UploadResult("quarantined","request_rejected")
            }
        }
    }
    fun redeem(db: BridgeDb, challenge: JSONObject) {
        val device = challenge.getString("device")
        val existing = db.outbox().enrollment()
        require(existing == null || (existing.device == device && existing.state != "revoked"))
        val key = DeviceIdentity.fingerprint()
        require(challenge.getString("key") == key)
        val proof = SyntheticSigner.enrollment(device,challenge.getString("destination"),challenge.getString("token"))
        val body = challenge.put("proof",proof).put("spki",SyntheticSigner.publicSpki()).toString()
        require(body.toByteArray().size <= 4096)
        client.newCall(Request.Builder().url("$ORIGIN/enroll").post(body.toRequestBody(json)).build()).execute().use {
            check(it.handshake != null && it.code == 201)
        }
        db.outbox().enroll(Enrollment(device=device,fingerprint=key,state="active"))
    }
}
