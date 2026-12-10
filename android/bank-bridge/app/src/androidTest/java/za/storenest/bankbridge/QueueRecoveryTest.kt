package za.storenest.bankbridge

import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Executors

/** Disposable lab build only. Each invocation can start in a fresh Android process. */
class QueueRecoveryTest {
    @Test fun stage() {
        val args = InstrumentationRegistry.getArguments()
        val c = InstrumentationRegistry.getInstrumentation().targetContext
        check(c.packageName.endsWith(".lab") && LabTransport.enabled)
        val db = BridgeDb.open(c)
        val box = db.outbox()
        val output = JSONObject()
        when (args.getString("stage")) {
            "enroll" -> {
                LabTransport.redeem(db,JSONObject().apply {
                    for (key in listOf("device","destination","token","key")) put(key,args.getString(key))
                })
                UploadSchedule.recover(c)
            }
            "seed" -> {
                val count = args.getString("count")!!.toInt()
                require(count in 1..1000)
                val pool = Executors.newFixedThreadPool(6)
                try {
                    val writes = (1..count).map {
                        pool.submit { check(db.queue().record(SyntheticEvidence.generate(3500)) == "Stored") }
                    }
                    writes.forEach { it.get() }
                } finally { pool.shutdownNow() }
                UploadSchedule.wake(c)
            }
            "resume" -> { box.resumeReviewed(DeviceIdentity.fingerprint()); UploadSchedule.recover(c) }
            "revoke" -> box.confirmRevoked(box.enrollment()!!.device,System.currentTimeMillis())
            "lease" -> {
                val row = requireNotNull(box.claim(System.currentTimeMillis()))
                output.put("leaseId",row.id)
            }
            "faults" -> {
                val sample = SyntheticEvidence.generate(3500)
                val sql = db.openHelper.writableDatabase
                sql.execSQL("""CREATE TEMP TRIGGER injected_write BEFORE INSERT ON synthetic_queue
                    BEGIN SELECT RAISE(ABORT,'synthetic storage failure'); END""")
                try {
                    assertTrue(runCatching { db.queue().record(sample) }.isFailure)
                    assertNull(db.queue().find(sample.id))
                    QueueDiagnostics.storageFailure(c)
                    assertEquals("local_storage",QueueDiagnostics.lastError(c))
                } finally { sql.execSQL("DROP TRIGGER injected_write") }
            }
        }
        val rows = mutableListOf<String>()
        val counts = JSONObject()
        db.openHelper.readableDatabase.query("SELECT id,bytes,state FROM upload_queue ORDER BY id").use {
            while (it.moveToNext()) {
                val bytes = it.getBlob(1)
                check(SyntheticEvidence.validate(bytes.toString(Charsets.UTF_8)).id == it.getString(0))
                val hash = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { b -> "%02x".format(b) }
                rows.add(it.getString(0)+hash)
                val state = it.getString(2)
                counts.put(state,counts.optInt(state)+1)
            }
        }
        output.put("counts",counts).put("size",rows.size).put("hash",
            MessageDigest.getInstance("SHA-256").digest(rows.joinToString("\n").toByteArray())
                .joinToString("") { "%02x".format(it) })
        output.put("key",DeviceIdentity.fingerprint()).put("enrollment",box.enrollment()?.state)
        output.put("network",c.getSystemService(android.net.ConnectivityManager::class.java)?.activeNetwork != null)
        output.put("error",QueueDiagnostics.lastError(c))
        File(c.cacheDir,"lab-state.json").writeText(output.toString())
    }
}
