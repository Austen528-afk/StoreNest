package za.storenest.bankbridge

import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import androidx.lifecycle.MutableLiveData

object ListenerHealth {
    val connected = MutableLiveData(false)

    fun label(granted: Boolean, connected: Boolean) = when {
        !granted -> "Access off"
        connected -> "Connected"
        else -> "Waiting for Android to connect"
    }
}

class BridgeListener : NotificationListenerService() {
    private val verifiedPackages = emptySet<String>()

    override fun onListenerConnected() { ListenerHealth.connected.value = true }
    override fun onListenerDisconnected() { ListenerHealth.connected.value = false }
    override fun onDestroy() {
        ListenerHealth.connected.value = false
        super.onDestroy()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        if (sbn.packageName !in verifiedPackages) return
        // Live parsing stays disabled even if the allowlist changes.
    }
}
