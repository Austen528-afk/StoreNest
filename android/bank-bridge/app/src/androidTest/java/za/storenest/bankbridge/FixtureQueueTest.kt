package za.storenest.bankbridge

import androidx.room.Room
import androidx.test.platform.app.InstrumentationRegistry
import com.google.gson.JsonParser
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.Executors

class FixtureQueueTest {
    @Test fun concurrentBurstsAndRevisionsUseRealRoomTransactions() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val db = Room.inMemoryDatabaseBuilder(context, BridgeDb::class.java).build()
        val pool = Executors.newFixedThreadPool(8)
        val posted = Instant.parse("2026-12-01T10:30:11Z")
        val captured = posted.plusSeconds(3600)
        val decision = FixtureParser.parse(FixtureParser.TITLE, "CREDIT|ZAR|35.00|SN0123456789ABCD")
        try {
            var total = 0
            for (size in listOf(40, 100)) {
                val ids = List(size) { UUID.randomUUID() }
                // Reuse some contents exactly and give others distinct references at the same amount.
                val fixtures = ids.mapIndexed { index, id ->
                    val ref = if (index % 2 == 0) "SN0123456789ABCD" else "SN%014X".format(index)
                    android.app.Notification.Builder(context, "fixture-tests")
                        .setContentTitle(FixtureParser.TITLE).setContentText("CREDIT|ZAR|35.00|$ref")
                        .addExtras(android.os.Bundle().apply { putString(CaptureVariant.INSTANCE, id.toString()) })
                        .build()
                }
                pool.invokeAll((fixtures + fixtures).shuffled().map { fixture -> Callable {
                    CaptureVariant.capture(fixture, posted, captured, { true }) { db }
                } }).forEach { it.get() }
                assertEquals(size, ids.map { db.observations().get(it.toString())!!.evidenceId }.distinct().size)
                total += size
                assertEquals(total, db.queue().count())
                val id = ids.first()
                val observation = db.observations().get(id.toString())!!
                val row = db.queue().find(observation.evidenceId)!!
                val evidence = JsonParser.parseString(row.body).asJsonObject
                assertEquals(posted.toString(), evidence["posted_at"].asString)
                assertEquals(captured.toString(), evidence["captured_at"].asString)
                val changed = FixtureParser.parse(FixtureParser.TITLE, "CREDIT|ZAR|100.00|-")
                assertEquals("Review", FixtureStore.record(db, id, changed, posted, captured))
                assertTrue(db.observations().get(id.toString())!!.review)
                assertEquals("Review", FixtureStore.record(db, id, decision, posted, captured))
                assertEquals(row, db.queue().find(observation.evidenceId))
            }
            val summary = android.app.Notification.Builder(context, "fixture-tests")
                .setGroup("test").setGroupSummary(true).setContentTitle(FixtureParser.TITLE)
                .setContentText("CREDIT|ZAR|35.00|-")
                .addExtras(android.os.Bundle().apply { putString(CaptureVariant.INSTANCE, UUID.randomUUID().toString()) })
                .build()
            CaptureVariant.capture(summary, posted, captured, { true }) { error("Group summary reached storage") }
            val secret = "OTP 123456"
            val rejected = FixtureParser.parse(FixtureParser.TITLE, secret)
            val unknown = UUID.randomUUID()
            assertEquals("SENSITIVE", FixtureStore.record(db, unknown, rejected, posted, captured))
            assertNull(db.observations().get(unknown.toString()))
            assertEquals("Inactive", FixtureStore.record(db, unknown, decision, posted, captured) { false })
            assertNull(db.observations().get(unknown.toString()))
            val partial = FixtureParser.parse(FixtureParser.TITLE, "CREDIT|ZAR|30.00|-")
            assertEquals("Stored", FixtureStore.record(db, unknown, partial, posted, captured))
            assertTrue(db.observations().get(unknown.toString())!!.review)
            assertEquals(total + 1, db.queue().count())
            val body = db.queue().last()!!.body
            assertFalse(body.contains(secret))
            assertFalse(body.contains("CREDIT|"))
            assertEquals(db.queue().last(), SyntheticEvidence.validate(body))
        } finally {
            pool.shutdownNow()
            db.close()
        }
    }
}
