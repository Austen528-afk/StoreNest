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
            "notification" -> {
                val reference = requireNotNull(args.getString("reference"))
                require(reference.matches(Regex("SN[0-9A-F]{14}")))
                val manager = c.getSystemService(android.app.NotificationManager::class.java)
                val channel = "candidate_fixture"
                manager.createNotificationChannel(android.app.NotificationChannel(channel, "Candidate fixture",
                    android.app.NotificationManager.IMPORTANCE_LOW))
                val occurrence = java.util.UUID.randomUUID().toString()
                val note = android.app.Notification.Builder(c,channel).setSmallIcon(android.R.drawable.ic_dialog_info)
                    .setContentTitle(FixtureParser.TITLE).setContentText("CREDIT|ZAR|35.00|$reference")
                    .addExtras(android.os.Bundle().apply { putString(CaptureVariant.INSTANCE,occurrence) })
                    .build()
                android.service.notification.NotificationListenerService.requestRebind(
                    android.content.ComponentName(c, BridgeListener::class.java))
                val bindDeadline = android.os.SystemClock.elapsedRealtime()+15000
                while (ListenerHealth.connected.value!=true && android.os.SystemClock.elapsedRealtime()<bindDeadline) Thread.sleep(100)
                check(ListenerHealth.connected.value==true) { "Fixture listener did not bind" }
                manager.notify(86,note)
                val deadline = android.os.SystemClock.elapsedRealtime()+15000
                while (db.observations().get(occurrence)==null &&
                        android.os.SystemClock.elapsedRealtime()<deadline) Thread.sleep(100)
                checkNotNull(db.observations().get(occurrence)) { "Fixture callback did not reach Room" }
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
            "revocationRace" -> {
                for (persistAck in listOf(false, true)) {
                    val name = "revocation-${java.util.UUID.randomUUID()}.db"
                    val fixture = BridgeDb.builder(c, name).build()
                    try {
                        val out = fixture.outbox()
                        val device = java.util.UUID.randomUUID().toString()
                        out.enroll(Enrollment(device=device, fingerprint="fixture", state="active"))
                        val now = System.currentTimeMillis()
                        fixture.queue().record(SyntheticEvidence.generate(3500))
                        val previous = requireNotNull(out.claim(now))
                        if (persistAck) out.acknowledge(previous, java.util.UUID.randomUUID().toString(), now)
                        fixture.queue().record(SyntheticEvidence.generate(3500))
                        val rejected = requireNotNull(out.claim(now))
                        out.pauseAuth(rejected, now)
                        out.confirmRevoked(device, now)
                        assertEquals(if (persistAck) 1 else 2, out.heartbeat().blocked)
                    } finally {
                        fixture.close()
                        c.deleteDatabase(name)
                    }
                }
            }
            "migration" -> {
                val name = "fixture-v2.db"
                val sample = SyntheticEvidence.generate(3500)
                c.openOrCreateDatabase(name,0,null).use { old ->
                    old.execSQL("CREATE TABLE synthetic_queue(id TEXT NOT NULL PRIMARY KEY, body TEXT NOT NULL, captured TEXT NOT NULL)")
                    old.execSQL("""CREATE TABLE synthetic_observations(instance TEXT NOT NULL PRIMARY KEY,
                        evidenceId TEXT NOT NULL,cents INTEGER NOT NULL,reference TEXT,reason TEXT NOT NULL,review INTEGER NOT NULL)""")
                    old.execSQL("INSERT INTO synthetic_queue VALUES(?,?,?)",arrayOf(sample.id,sample.body,sample.captured))
                    old.version = 2
                }
                val upgraded = BridgeDb.builder(c,name).build()
                try {
                    val out = upgraded.outbox()
                    out.enroll(Enrollment(device=java.util.UUID.randomUUID().toString(),fingerprint="fixture",state="active"))
                    val now = System.currentTimeMillis()
                    val dead = requireNotNull(out.claim(now))
                    assertEquals(sample.id,dead.id)
                    assertArrayEquals(sample.body.toByteArray(),dead.bytes)
                    assertNull(out.claim(now+1))
                    val recovered = requireNotNull(out.claim(now+90_001))
                    assertNotEquals(dead.lease,recovered.lease)
                    assertEquals(0,out.finish(dead.id,dead.lease!!,"acknowledged",0,null,"obsolete",now,now))
                    assertEquals(1,out.finish(recovered.id,recovered.lease!!,"retry",now,"network",null,null,now))
                } finally { upgraded.close() }
                c.deleteDatabase(name)
            }
            "faults" -> {
                val sample = SyntheticEvidence.generate(3500)
                val sql = db.openHelper.writableDatabase
                sql.execSQL("""CREATE TEMP TRIGGER injected_write BEFORE INSERT ON synthetic_queue
                    BEGIN SELECT RAISE(ABORT,'synthetic storage failure'); END""")
                try {
                    assertTrue(runCatching { QueueDiagnostics.persist(c) { db.queue().record(sample) } }.isFailure)
                    assertNull(db.queue().find(sample.id))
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
        args.getString("receiptFor")?.let { id ->
            db.openHelper.readableDatabase.query("SELECT receipt FROM upload_queue WHERE id=? AND state='acknowledged'",arrayOf(id)).use {
                check(it.moveToFirst())
                output.put("receiptForLost",it.getString(0))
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
