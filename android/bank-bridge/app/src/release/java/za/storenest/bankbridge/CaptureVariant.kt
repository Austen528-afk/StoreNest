package za.storenest.bankbridge

import android.content.Context
import android.service.notification.StatusBarNotification
import java.time.Instant

// No approved bank identities or sample-backed parser in a release build.
@Suppress("UNUSED_PARAMETER")
object CaptureVariant {
    fun candidate(context: Context, pkg: String) = false
    fun policy(context: Context) = PublisherPolicy(emptyList())
    fun receive(context: Context, sbn: StatusBarNotification, observed: Instant, active: () -> Boolean) = Unit
}
