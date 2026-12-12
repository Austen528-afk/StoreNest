package za.storenest.bankbridge

import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import androidx.lifecycle.MutableLiveData

object ListenerHealth {
    val connected = MutableLiveData(false)
    val captureIssue = MutableLiveData<String>()

    fun label(granted: Boolean, connected: Boolean) = when {
        !granted -> "Access off"
        connected -> "Connected"
        else -> "Waiting for Android to connect"
    }
}

class BridgeListener : NotificationListenerService() {
    private val executor = java.util.concurrent.ThreadPoolExecutor(
        1, 1, 0, java.util.concurrent.TimeUnit.SECONDS, java.util.concurrent.ArrayBlockingQueue(1024)
    )
    @Volatile private var session = 0L
    @Volatile private var connected = false
    private fun disconnect() {
        connected = false
        session++
        executor.queue.clear()
        ListenerHealth.connected.value = false
    }

    override fun onListenerConnected() {
        session++
        connected = true
        UploadSchedule.recover(this)
        ListenerHealth.connected.value = true
    }
    override fun onListenerDisconnected() = disconnect()
    override fun onDestroy() {
        disconnect()
        executor.shutdownNow()
        super.onDestroy()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        if (!connected || !CaptureVariant.candidate(this, sbn.packageName)) return
        if (sbn.user != android.os.Process.myUserHandle()) return
        val epoch = session
        val observed = java.time.Instant.now()
        try {
            executor.execute {
                fun active() = connected && session == epoch &&
                    getSystemService(android.app.NotificationManager::class.java)
                        ?.isNotificationListenerAccessGranted(android.content.ComponentName(this, BridgeListener::class.java)) == true
                if (!active()) return@execute
                try {
                    // API 28 cannot independently check the posting delegate.
                    if (android.os.Build.VERSION.SDK_INT < 29) return@execute
                    val installed = PublisherPolicy.installed(this, sbn.packageName) ?: return@execute
                    val policy = CaptureVariant.policy(this)
                    policy.verify(sbn.packageName, sbn.opPkg, installed.pkg, installed.uid == sbn.uid,
                        installed.signers) ?: return@execute
                    if (active() && sbn.notification.flags and android.app.Notification.FLAG_GROUP_SUMMARY == 0) {
                        CaptureVariant.receive(this, sbn, observed, ::active)
                    }
                } catch (_: android.content.pm.PackageManager.NameNotFoundException) {
                    // Package removed or invisible.
                } catch (_: android.database.sqlite.SQLiteException) {
                    QueueDiagnostics.storageFailure(this)
                } catch (_: RuntimeException) {
                    ListenerHealth.captureIssue.postValue("Capture unavailable; review device health")
                }
            }
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            ListenerHealth.captureIssue.value = "Callback capacity exceeded; observations may be missing"
        }
    }
}
