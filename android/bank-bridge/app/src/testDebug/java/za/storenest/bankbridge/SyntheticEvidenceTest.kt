package za.storenest.bankbridge

import com.google.gson.JsonParser
import org.junit.Assert.*
import org.junit.Test

class SyntheticEvidenceTest {
    @Test fun amountsReferencesAndReplay() {
        val rows = listOf(3000L, 3500L, 10000L, 3500L).map { cents ->
            SyntheticEvidence.generate(cents).also { row ->
                val json = JsonParser.parseString(row.body).asJsonObject
                assertEquals(cents, json["amount_cents"].asLong)
                assertTrue(json["reference"].asString.matches(Regex("SN[0-9A-F]{14}")))
                assertEquals(row, SyntheticEvidence.validate(row.body))
            }
        }
        assertEquals(4, rows.map { it.id }.distinct().size)
        assertEquals(4, rows.map { JsonParser.parseString(it.body).asJsonObject["reference"] }.distinct().size)
        val missing = SyntheticEvidence.generate(3500, true)
        assertTrue(JsonParser.parseString(missing.body).asJsonObject["reference"].isJsonNull)
    }

    @Test fun rejectsMalformedTestData() {
        val good = SyntheticEvidence.generate(3500, true).body
        val bad = listOf(
            good.replace("3500", "0"), good.replace("\"amount_cents\":3500", "\"amount_cents\":35.0"),
            good.replace("\"amount_cents\":3500", "\"amount_cents\":\"3500\""),
            good.replace("null", "\"sn0123456789abcd\""), good.replace("null", "\"SN123\""),
            good.replace("\"version\":1", "\"version\":2"), good.replace("capitec", "other"),
            good.replace("credit", "debit"), good.replace("ZAR", "USD"),
            good.replaceFirst("{", "{\"version\":1,"), good.replaceFirst("{", "{\"order_id\":1,"),
            good.replace("\"reference\":null,", ""), good.replace("Z\"", "+02:00\""),
            good.replace(Regex("\"evidence_id\":\"[^\"]+\""), "\"evidence_id\":\"invalid\""),
            good.replace("3500", "9007199254740992"), good + "x", " ".repeat(4096) + good
        )
        for (body in bad) assertTrue("Expected rejection", runCatching { SyntheticEvidence.validate(body) }.isFailure)
    }

    @Test fun repeatAndConflictPreserveOriginalWhileSameAmountsStayDistinct() {
        val queue = object : LocalQueue() {
            val entries = mutableMapOf<String, TestRow>()
            override fun insert(row: TestRow): Long =
                if (entries.putIfAbsent(row.id, row) == null) entries.size.toLong() else -1L
            override fun find(id: String) = entries[id]
            override fun count() = entries.size
            override fun last() = entries.values.lastOrNull()
        }
        val first = SyntheticEvidence.generate(3500)
        val second = SyntheticEvidence.generate(3500)
        assertEquals("Stored", queue.record(first))
        assertEquals("Duplicate ignored", queue.record(first))
        val conflict = SyntheticEvidence.validate(first.body.replace("\"amount_cents\":3500", "\"amount_cents\":3000"))
        assertEquals("Conflicting ID rejected", queue.record(conflict))
        assertEquals(first, queue.find(first.id))
        assertEquals("Stored", queue.record(second))
        assertEquals(2, queue.count())
    }

    @Test fun accessRevocationOverridesPreviousConnection() {
        assertEquals("Access off", ListenerHealth.label(false, true))
        assertEquals("Access off", ListenerHealth.label(false, false))
        assertEquals("Waiting for Android to connect", ListenerHealth.label(true, false))
        assertEquals("Connected", ListenerHealth.label(true, true))
    }
}
