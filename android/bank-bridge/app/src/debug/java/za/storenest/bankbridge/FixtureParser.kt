package za.storenest.bankbridge

enum class Reason { EXACT, MISSING_REFERENCE, INVALID_REFERENCE, DEBIT, NON_TRANSACTION, AMBIGUOUS,
    UNSUPPORTED, REDACTED, SENSITIVE, INVALID_AMOUNT, WRONG_CURRENCY }
enum class Confidence { EXACT_TEMPLATE, REVIEW_ONLY, NONE }
data class Decision(val reason: Reason, val confidence: Confidence = Confidence.NONE,
                    val cents: Long? = null, val reference: String? = null)
interface NotificationParser {
    val version: Int
    fun parse(title: String?, body: String?): Decision
}

/** Closed, artificial grammar. No bank wording is assumed. */
object FixtureParser : NotificationParser {
    const val TITLE = "StoreNest synthetic fixture v1"
    override val version = 1
    private val sensitive = Regex("""(?i)otp|pass(word|code)|\bpin\b|one.time|authenticat|balance|account|customer|login|verification.code""")
    private val money = Regex("""(0|[1-9][0-9]{0,13})\.([0-9]{2})""")
    private val ref = Regex("SN[0-9A-F]{14}")

    override fun parse(title: String?, body: String?): Decision {
        if (title.isNullOrBlank() || body.isNullOrBlank()) return Decision(Reason.REDACTED)
        if (body.length > 160 || title.length > 80) return Decision(Reason.UNSUPPORTED)
        if (sensitive.containsMatchIn(title) || sensitive.containsMatchIn(body)) return Decision(Reason.SENSITIVE)
        if (title != TITLE) return Decision(Reason.UNSUPPORTED)
        val tokens = body.split('|')
        if ("CREDIT" in tokens && "DEBIT" in tokens) return Decision(Reason.AMBIGUOUS)
        when (tokens.first()) {
            "DEBIT" -> return Decision(Reason.DEBIT)
            "NOTICE" -> return Decision(Reason.NON_TRANSACTION)
            "TRANSFER" -> return Decision(Reason.AMBIGUOUS)
            "CREDIT" -> Unit
            else -> return Decision(Reason.UNSUPPORTED)
        }
        if (tokens.size < 3) return Decision(Reason.INVALID_AMOUNT)
        if (tokens.size > 4) return Decision(Reason.UNSUPPORTED)
        if (tokens[1] != "ZAR") return Decision(Reason.WRONG_CURRENCY)
        val digits = money.matchEntire(tokens[2]) ?: return Decision(Reason.INVALID_AMOUNT)
        val cents = digits.groupValues[1].toLong() * 100 + digits.groupValues[2].toLong()
        if (cents !in 1L..9_007_199_254_740_991L) return Decision(Reason.INVALID_AMOUNT)
        val value = tokens.getOrNull(3)
        return when {
            value == null || value == "-" -> Decision(Reason.MISSING_REFERENCE, Confidence.REVIEW_ONLY, cents)
            ref.matches(value) -> Decision(Reason.EXACT, Confidence.EXACT_TEMPLATE, cents, value)
            value.matches(Regex("(?i)SN[0-9a-f]{0,14}")) ->
                Decision(Reason.INVALID_REFERENCE, Confidence.REVIEW_ONLY, cents)
            else -> Decision(Reason.UNSUPPORTED)
        }
    }
}

/** Owner-configured coverage metadata. Never an acceptance or payment-state predicate. */
data class CoverageThreshold(val configuredCents: Long = 3000) {
    init { require(configuredCents > 0) }
    fun describe(cents: Long) = when {
        cents < configuredCents -> "Below configured threshold"
        cents == configuredCents -> "At threshold: delivery unverified"
        else -> "Above configured threshold: delivery unverified"
    }
}
