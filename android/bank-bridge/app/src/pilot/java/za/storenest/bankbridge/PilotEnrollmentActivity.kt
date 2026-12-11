package za.storenest.bankbridge

import android.app.AlertDialog
import android.os.Bundle
import android.util.Base64
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import org.json.JSONObject
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.util.UUID

class PilotEnrollmentActivity : ComponentActivity() {
    private lateinit var status: TextView
    private var response: ByteArray? = null
    private val saveProof = registerForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        val bytes = response
        response = null
        if (uri != null && bytes != null) {
            status.text = runCatching {
                requireNotNull(contentResolver.openOutputStream(uri, "wt")).use { it.write(bytes) }
                "Proof saved. The operator must redeem it before the challenge expires."
            }.getOrElse { "Could not save proof. Select the challenge again." }
        }
        bytes?.fill(0)
    }
    private val openChallenge = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) runCatching {
            val raw = requireNotNull(contentResolver.openInputStream(uri)).use { input ->
                val bytes = ByteArray(4097)
                var size = 0
                while (size < bytes.size) {
                    val n = input.read(bytes, size, bytes.size - size)
                    if (n == -1) break
                    require(n > 0)
                    size += n
                }
                require(size in 1..4096)
                String(bytes, 0, size, Charsets.UTF_8)
            }
            val challenge = JSONObject(raw)
            require(challenge.keys().asSequence().toSet() == setOf("device", "destination", "key", "token"))
            for (field in listOf("device", "destination")) {
                val value = challenge.getString(field)
                val id = UUID.fromString(value)
                require(id.version() == 4 && id.variant() == 2 && id.toString() == value)
            }
            require(challenge.getString("key") == DeviceIdentity.fingerprint())
            require(challenge.getString("token").matches(Regex("[0-9a-f]{64}")))
            AlertDialog.Builder(this).setTitle("Confirm isolated pilot enrollment")
                .setMessage("Compare these values with the operator.\nDevice: ${challenge.getString("device")}\nDestination: ${challenge.getString("destination")}")
                .setNegativeButton("Cancel", null).setPositiveButton("Sign proof") { _, _ ->
                    runCatching {
                        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
                        val message = listOf("storenest-bridge-enroll-synthetic-v1", "POST", "/api/bank-bridge/v1/enroll",
                            challenge.getString("device"), challenge.getString("destination"), challenge.getString("key"),
                            challenge.getString("token")).joinToString("\n").toByteArray(Charsets.UTF_8)
                        val proof = Signature.getInstance("SHA256withECDSA").run {
                            initSign(store.getKey(DeviceIdentity.alias, null) as PrivateKey)
                            update(message)
                            sign()
                        }
                        challenge.put("spki", Base64.encodeToString(store.getCertificate(DeviceIdentity.alias).publicKey.encoded, Base64.NO_WRAP))
                        challenge.put("proof", Base64.encodeToString(proof, Base64.NO_WRAP))
                        response = challenge.toString().toByteArray(Charsets.UTF_8)
                        saveProof.launch("pilot-proof.json")
                    }.onFailure { status.text = "Could not sign enrollment proof." }
                }.show()
        }.onFailure { status.text = "Invalid challenge or fingerprint mismatch." }
    }
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        val panel = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        status = TextView(this).apply { text = "Select the operator challenge from local USB storage. Save the proof locally for the operator." }
        panel.addView(status)
        panel.addView(Button(this).apply {
            text = "Open challenge"
            setOnClickListener { openChallenge.launch(arrayOf("application/json", "application/octet-stream")) }
        })
        setContentView(panel)
    }
}
