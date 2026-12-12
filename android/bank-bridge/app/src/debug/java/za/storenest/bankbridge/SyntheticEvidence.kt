package za.storenest.bankbridge

import com.google.gson.JsonObject
import com.google.gson.Strictness
import com.google.gson.stream.JsonReader
import com.google.gson.stream.JsonToken
import java.io.StringReader
import java.time.Instant
import java.util.UUID

object SyntheticEvidence {
    private val constants = mapOf("source" to "android_notification", "bank" to "capitec",
        "direction" to "credit", "currency" to "ZAR")
    private val fields = constants.keys + setOf("version", "parser_version", "amount_cents",
        "evidence_id", "reference", "posted_at", "captured_at")
    private val refPattern = Regex("SN[0-9A-F]{14}")
    private val uuidPattern = Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}")
    private val utcPattern = Regex("""\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?Z""")

    fun generate(cents: Long, missing: Boolean = false): TestRow {
        val time = Instant.now().toString()
        val ref = if (missing) null else "SN" + UUID.randomUUID().toString()
            .replace("-", "").takeLast(14).uppercase(java.util.Locale.ROOT)
        return observation(cents, ref, time, time, 1)
    }

    fun observation(cents: Long, reference: String?, posted: String, captured: String, parser: Int): TestRow {
        val body = JsonObject().apply {
            addProperty("version", 1)
            addProperty("parser_version", parser)
            constants.forEach { (key, value) -> addProperty(key, value) }
            addProperty("evidence_id", UUID.randomUUID().toString())
            addProperty("amount_cents", cents)
            addProperty("reference", reference)
            addProperty("posted_at", posted)
            addProperty("captured_at", captured)
        }.toString()
        return validate(body)
    }

    fun validate(body: String): TestRow {
        require(body.toByteArray(Charsets.UTF_8).size <= 4096)
        val values = mutableMapOf<String, String?>()
        JsonReader(StringReader(body)).use { r ->
            r.strictness = Strictness.STRICT
            r.beginObject()
            while (r.hasNext()) {
                val key = r.nextName()
                require(key in fields && key !in values)
                values[key] = when {
                    key in setOf("version", "parser_version", "amount_cents") -> {
                        require(r.peek() == JsonToken.NUMBER)
                        r.nextString().also { require(it.matches(Regex("[1-9][0-9]*"))) }
                    }
                    key == "reference" && r.peek() == JsonToken.NULL -> { r.nextNull(); null }
                    else -> { require(r.peek() == JsonToken.STRING); r.nextString() }
                }
            }
            r.endObject()
            require(r.peek() == JsonToken.END_DOCUMENT)
        }
        require(values.keys == fields && constants.all { values[it.key] == it.value })
        require(values["version"] == "1" && values["parser_version"] == "1")
        require(values["amount_cents"]!!.toLong() in 1L..9_007_199_254_740_991L)
        val id = values["evidence_id"]!!
        require(uuidPattern.matches(id))
        values["reference"]?.let { require(refPattern.matches(it)) }
        for (key in listOf("posted_at", "captured_at")) {
            val time = values[key]!!
            require(utcPattern.matches(time))
            Instant.parse(time)
        }
        return TestRow(UUID.fromString(id).toString(), body, values["captured_at"]!!)
    }
}
