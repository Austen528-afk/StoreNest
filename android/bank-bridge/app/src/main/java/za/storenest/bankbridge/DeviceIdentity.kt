package za.storenest.bankbridge

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.ECGenParameterSpec

object DeviceIdentity {
    internal const val alias = "bridge-device-v1"

    @Synchronized fun fingerprint(): String {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (!store.containsAlias(alias)) {
            val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256).build()
            KeyPairGenerator.getInstance("EC", "AndroidKeyStore").apply {
                initialize(spec)
                generateKeyPair()
            }
        }
        val publicKey = store.getCertificate(alias).publicKey
        val privateKey = store.getKey(alias, null) as java.security.PrivateKey
        check(privateKey.encoded == null)
        val challenge = java.security.SecureRandom().generateSeed(32)
        val signature = Signature.getInstance("SHA256withECDSA")
        signature.initSign(privateKey)
        signature.update(challenge)
        val proof = signature.sign()
        signature.initVerify(publicKey)
        signature.update(challenge)
        check(signature.verify(proof))
        return MessageDigest.getInstance("SHA-256").digest(publicKey.encoded)
            .joinToString("") { "%02x".format(it) }
    }
}
