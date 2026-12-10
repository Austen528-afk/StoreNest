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
                val results = pool.invokeAll((ids + ids).shuffled().map { id -> Callable {
                    FixtureStore.record(db, id, decision, posted, captured)
                } }).map { it.get() }
                assertEquals(size, results.count { it == "Stored" })
                assertEquals(size, results.count { it == "Repeat" })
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
