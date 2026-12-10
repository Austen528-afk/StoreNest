package za.storenest.bankbridge

import android.util.Base64
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.Signature
import java.time.Instant
import java.util.UUID

/** Offline debug signing. No networking capability or user-supplied URL. */
object SyntheticSigner {
    private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }
    private fun base64(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP)
    private fun uuid(value: String) = UUID.fromString(value).let {
        it.version() == 4 && it.variant() == 2 && it.toString() == value
    }

    fun publicSpki(): String {
        DeviceIdentity.fingerprint()
        return base64(store().getCertificate(DeviceIdentity.alias).publicKey.encoded)
    }
    private fun proof(lines: List<String>): String {
        val key = store().getKey(DeviceIdentity.alias, null) as PrivateKey
        return base64(Signature.getInstance("SHA256withECDSA").run {
            initSign(key)
            update(lines.joinToString("\n").toByteArray(Charsets.UTF_8))
            sign()
        })
    }
    fun enrollment(device: String, destination: String, token: String): String {
        require(uuid(device) && uuid(destination) && token.matches(Regex("[0-9a-f]{64}")))
        return proof(listOf("storenest-bridge-enroll-synthetic-v1", "POST", "/api/bank-bridge/v1/enroll",
            device, destination, DeviceIdentity.fingerprint(), token))
    }
    fun headers(device: String, evidence: TestRow, bytes: ByteArray = evidence.body.toByteArray(Charsets.UTF_8)): Map<String, String> {
        require(uuid(device) && SyntheticEvidence.validate(evidence.body) == evidence)
        val fingerprint = DeviceIdentity.fingerprint()
        val timestamp = Instant.now().epochSecond.toString()
        val nonce = hex(ByteArray(16).also { SecureRandom().nextBytes(it) })
        val digest = hex(MessageDigest.getInstance("SHA-256").digest(bytes))
        val signature = proof(listOf("storenest-bridge-synthetic-v1", "POST", "/api/bank-bridge/v1/evidence",
            device, fingerprint, timestamp, nonce, digest))
        return mapOf("x-bridge-device" to device, "x-bridge-key" to fingerprint,
            "x-bridge-algorithm" to "ES256-DER", "x-bridge-timestamp" to timestamp,
            "x-bridge-nonce" to nonce, "x-bridge-signature" to signature)
    }
}
