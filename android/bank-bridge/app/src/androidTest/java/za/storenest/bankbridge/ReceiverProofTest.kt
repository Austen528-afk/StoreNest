package za.storenest.bankbridge

import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Test
import java.io.File

class ReceiverProofTest {
    @Test fun exportOfflineSyntheticProof() {
        val args = InstrumentationRegistry.getArguments()
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val payload = JSONObject().put("key", DeviceIdentity.fingerprint()).put("spki", SyntheticSigner.publicSpki())
        args.getString("device")?.let { device ->
            val body = SyntheticEvidence.generate(3500)
            payload.put("proof", SyntheticSigner.enrollment(device, args.getString("destination")!!, args.getString("token")!!))
            payload.put("body", body.body)
            payload.put("headers", JSONObject(SyntheticSigner.headers(device, body)))
            payload.put("retry", JSONObject(SyntheticSigner.headers(device, body)))
        }
        File(context.cacheDir, "synthetic-proof.json").writeText(payload.toString())
    }
}
