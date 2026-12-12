package za.storenest.bankbridge

import android.app.Notification
import android.content.Context
import android.os.Process
import android.service.notification.StatusBarNotification
import java.time.Instant
import java.util.UUID

object CaptureVariant {
    // In-process observer used only by the disposable emulator measurement test.
    @Volatile internal var measuredCapture: ((String, Long, Long, Long, Long) -> Unit)? = null
    @Volatile internal var measuredAttempt: ((String, Long) -> Unit)? = null
    const val INSTANCE = "za.storenest.bankbridge.synthetic_instance_v1"
    fun candidate(context: Context, pkg: String) = pkg == context.packageName
    fun policy(context: Context): PublisherPolicy {
        // The debug APK trusts only its OWN sandbox and current signer set for test fixtures.
        val own = PublisherPolicy.installed(context, context.packageName)
        val revisions = if (own == null || own.uid != Process.myUid()) emptyList()
            else listOf(PublisherRevision(1, context.packageName, own.signers))
        return PublisherPolicy(revisions)
    }

    fun receive(context: Context, sbn: StatusBarNotification, observed: Instant, active: () -> Boolean) {
        val observer = measuredCapture
        val started = if (observer != null) System.currentTimeMillis() else 0L
        QueueDiagnostics.persist(context) {
            capture(sbn.notification, Instant.ofEpochMilli(sbn.postTime), observed, active) { BridgeDb.open(context) }
        }
        val committed = if (observer != null) System.currentTimeMillis() else 0L
        UploadSchedule.wake(context)
        if (observer != null) sbn.notification.extras?.getString(INSTANCE)?.let {
            observer(it, observed.toEpochMilli(), started, committed, System.currentTimeMillis())
        }
    }

    fun capture(n: Notification, posted: Instant, observed: Instant, active: () -> Boolean, db: () -> BridgeDb) {
        if (!active() || n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return
        val extras = n.extras ?: return
        val token = extras.getString(INSTANCE) ?: return
        val id = runCatching { UUID.fromString(token) }.getOrNull() ?: return
        if (id.version() != 4 || id.variant() != 2 || id.toString() != token) return
        // Only a simple title/body fixture is eligible. Do not inspect extended message content.
        val extended = listOf(Notification.EXTRA_BIG_TEXT, Notification.EXTRA_MESSAGES,
            Notification.EXTRA_SUB_TEXT, Notification.EXTRA_TEXT_LINES, Notification.EXTRA_INFO_TEXT,
            Notification.EXTRA_SUMMARY_TEXT, Notification.EXTRA_HISTORIC_MESSAGES)
        val decision = if (extended.any(extras::containsKey)) Decision(Reason.UNSUPPORTED)
            else FixtureParser.parse(extras.getCharSequence(Notification.EXTRA_TITLE) as? String,
                extras.getCharSequence(Notification.EXTRA_TEXT) as? String)
        FixtureStore.record(db(), id, decision, posted, observed, active)
    }
}

object FixtureStore {
    fun record(db: BridgeDb, instance: UUID, decision: Decision, posted: Instant, captured: Instant,
               active: () -> Boolean = { true }): String {
        require(instance.version() == 4 && instance.variant() == 2)
        val id = instance.toString()
        return db.runInTransaction(java.util.concurrent.Callable {
            if (!active()) return@Callable "Inactive"
            val observations = db.observations()
            val original = observations.get(id)
            val cents = decision.cents
            if (original != null) {
                if (original.cents != cents || original.reference != decision.reference ||
                    original.reason != decision.reason.name) {
                    observations.hold(id, "REVISION_CONFLICT")
                    return@Callable "Review"
                }
                return@Callable "Repeat"
            }
            if (cents == null) return@Callable decision.reason.name
            val row = SyntheticEvidence.observation(cents, decision.reference, posted.toString(),
                captured.toString(), FixtureParser.version)
            db.queue().insert(row).also { check(it != -1L) }
            observations.insert(FixtureObservation(id, row.id, cents, decision.reference, decision.reason.name,
                decision.confidence == Confidence.REVIEW_ONLY))
            "Stored"
        })
    }
}
