package za.storenest.bankbridge

import org.junit.Assert.*
import org.junit.Test

class NotificationParserTest {
    private fun parse(body: String?) = FixtureParser.parse(FixtureParser.TITLE, body)
    private val ref = "SN0123456789ABCD"

    @Test fun packageSignerRotationAndDelegateChecks() {
        val pkg = "example.synthetic"
        val old = "a".repeat(64)
        val fresh = "b".repeat(64)
        val first = PublisherRevision(1, pkg, setOf(old))
        val second = PublisherRevision(2, pkg, setOf(fresh))
        val policy = PublisherPolicy(listOf(second))
        fun verify(post: String = pkg, delegate: String = post, installed: String = post,
                   uid: Boolean = true, keys: Set<String> = setOf(fresh)) =
            policy.verify(post, delegate, installed, uid, keys)
        assertEquals(second, verify())
        assertNull(verify(post = "example.impostor")) // Copying the fixture title confers no identity.
        assertNull(verify(delegate = "example.impostor"))
        assertNull(verify(installed = "example.impostor"))
        assertNull(verify(uid = false))
        assertNull(verify(keys = setOf(old)))
        assertNull(verify(keys = setOf(fresh, old)))
        assertNull(verify(keys = emptySet()))
        assertEquals(first, PublisherPolicy(listOf(first, second)).verify(pkg, pkg, pkg, true, setOf(old)))
        assertNull(PublisherPolicy(emptyList()).verify(pkg, pkg, pkg, true, setOf(fresh)))
    }

    @Test fun exactAmountsAndUnverifiedCoverageBoundary() {
        val amounts = mapOf("29.99" to 2999L, "30.00" to 3000L, "30.01" to 3001L,
            "35.00" to 3500L, "100.00" to 10000L)
        for ((amount, cents) in amounts) {
            assertEquals(Decision(Reason.EXACT, Confidence.EXACT_TEMPLATE, cents, ref),
                parse("CREDIT|ZAR|$amount|$ref"))
        }
        assertTrue(CoverageThreshold().describe(3000).contains("unverified"))
        assertTrue(CoverageThreshold(3500).describe(3001).startsWith("Below"))
    }

    @Test fun exactCaseOrReviewWithoutGuessing() {
        for (tail in listOf("", "|-", "|sn0123456789abcd", "|SN01234")) {
            val result = parse("CREDIT|ZAR|35.00$tail")
            assertEquals(Confidence.REVIEW_ONLY, result.confidence)
            assertNull(result.reference)
            assertEquals(3500L, result.cents)
        }
    }

    @Test fun malformedDirectionSensitiveAndUnexpectedContentFailClosed() {
        val cases = mapOf(null to Reason.REDACTED, "DEBIT|ZAR|35.00" to Reason.DEBIT,
            "CREDIT|ZAR|35.00|DEBIT" to Reason.AMBIGUOUS,
            "NOTICE" to Reason.NON_TRANSACTION, "TRANSFER|ZAR|35.00" to Reason.AMBIGUOUS,
            "CREDIT|USD|35.00" to Reason.WRONG_CURRENCY, "CREDIT|ZAR" to Reason.INVALID_AMOUNT,
            "CREDIT|ZAR|35.00|Jane Example" to Reason.UNSUPPORTED,
            "CREDIT|ZAR|35.00|123456789" to Reason.UNSUPPORTED,
            "CREDIT|ZAR|35.00|$ref|OTP 123456" to Reason.SENSITIVE,
            "CREDIT|ZAR|35.00|account balance" to Reason.SENSITIVE)
        for ((body, reason) in cases) assertEquals(Decision(reason), parse(body))
        for (bad in listOf("0.00", "-0.50", "30.1", "30", "nan", "3e2", "30.999",
                "90071992547409.92", "30,00", " 30.00", "+30.00")) {
            assertEquals(Decision(Reason.INVALID_AMOUNT), parse("CREDIT|ZAR|$bad"))
        }
        assertEquals(Decision(Reason.UNSUPPORTED), FixtureParser.parse("Capitec", "CREDIT|ZAR|35.00"))
        assertEquals(Decision(Reason.SENSITIVE), FixtureParser.parse("PIN", "CREDIT|ZAR|35.00"))
    }
}
