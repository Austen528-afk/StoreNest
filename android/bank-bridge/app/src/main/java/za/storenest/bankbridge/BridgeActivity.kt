package za.storenest.bankbridge

import android.app.NotificationManager
import android.content.ComponentName
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Bundle
import android.provider.Settings
import android.widget.*
import androidx.activity.ComponentActivity
import androidx.work.*
import java.util.concurrent.Executors

class BridgeActivity : ComponentActivity() {
    private lateinit var layout: LinearLayout
    private var healthSource: androidx.lifecycle.LiveData<QueueHealth>? = null
    private var device = "Checking local key…"
    private var screen = ""
    private var statusText: TextView? = null
    private val io = Executors.newSingleThreadExecutor()
    private val network by lazy { checkNotNull(getSystemService(ConnectivityManager::class.java)) }
    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) = refresh()
        override fun onLost(network: Network) = refresh()
        private fun refresh() { runOnUiThread { refreshDeviceStatus() } }
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val scroll = ScrollView(this)
        layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val pad = (20 * resources.displayMetrics.density).toInt()
            setPadding(pad, pad, pad, pad)
            setOnApplyWindowInsetsListener { view, insets ->
                view.setPadding(pad, pad + insets.systemWindowInsetTop, pad, pad + insets.systemWindowInsetBottom)
                insets
            }
        }
        scroll.addView(layout)
        setContentView(scroll)
        welcome()
        UploadSchedule.recover(this)
        ListenerHealth.connected.observe(this) { refreshDeviceStatus() }
        ListenerHealth.captureIssue.observe(this) { refreshDeviceStatus() }
        runLocal({ DeviceIdentity.fingerprint() }) { device = it; refreshDeviceStatus() }
    }

    override fun onStart() {
        super.onStart()
        network.registerDefaultNetworkCallback(callback)
    }

    override fun onResume() { super.onResume(); refreshDeviceStatus() }
    override fun onStop() { network.unregisterNetworkCallback(callback); super.onStop() }
    override fun onDestroy() { io.shutdown(); super.onDestroy() }

    fun runLocal(job: () -> String, done: (String) -> Unit) {
        io.execute {
            val result = try { job() } catch (_: android.database.sqlite.SQLiteException) {
                QueueDiagnostics.storageFailure(this)
                "Local storage unavailable; a capture gap is possible"
            } catch (_: Exception) { "Unavailable: local operation failed" }
            runOnUiThread { if (!isDestroyed && !isFinishing) done(result) }
        }
    }

    fun page(title: String) {
        healthSource?.removeObservers(this)
        screen = title
        statusText = null
        layout.removeAllViews()
        line(title).textSize = 26f
    }
    fun line(value: String): TextView = TextView(this).apply {
        text = value
        textSize = 17f
        this@BridgeActivity.layout.addView(this)
    }
    fun button(label: String, click: () -> Unit) {
        layout.addView(Button(this).apply { text = label; setOnClickListener { click() } })
    }
    fun notice(message: String) {
        if (screen == "Developer testing") line(message.ifEmpty { "Generate a synthetic event first." })
    }

    private fun welcome() {
        page("StoreNest Bank Bridge")
        line("Android notification access is optional. It can expose private messages and sensitive information from other apps.")
        line("Bank Bridge is intended to detect incoming payments for independent verification. Live capture and cloud transmission are disabled. You can use status and synthetic tests without granting access.")
        button("Review optional access in Android settings") {
            try { startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }
            catch (_: android.content.ActivityNotFoundException) { line("Open Notification access in Android settings.") }
        }
        button("Continue to status") { status() }
    }

    fun status() {
        page("Connection status")
        statusText = line("")
        refreshDeviceStatus()
        val queueStatus = line("Reading synthetic queue…")
        runLocal({
            val queue = BridgeDb.open(this).queue()
            val last = queue.last()
            "Local synthetic queue readable · ${queue.count()} entries\nLast stored synthetic event · " +
                (last?.let { "${it.captured} · ${it.id}" } ?: "None")
        }) { queueStatus.text = it }
        button("Run local queue health check") {
            val work = OneTimeWorkRequestBuilder<QueueHealthWorker>().build()
            val manager = WorkManager.getInstance(this)
            manager.enqueue(work)
            val observation = manager.getWorkInfoByIdLiveData(work.id)
            observation.observe(this) { info ->
                if (info != null && info.state.isFinished) {
                    observation.removeObservers(this)
                    if (queueStatus.isAttachedToWindow) queueStatus.append("\nLocal worker · ${info.state}")
                }
            }
        }
        val healthText = line("Checking delivery state…")
        healthSource = BridgeDb.open(this).outbox().observe().also { source ->
            source.observe(this) { h ->
                val age = h.oldest?.let { "${((System.currentTimeMillis()-it)/1000).coerceAtLeast(0)} s" } ?: "None"
                healthText.text = listOf("Local enrollment · ${h.enrollment ?: "Unprovisioned"}",
                    "Pending ${h.pending} · In flight ${h.leased} · Retryable ${h.retryable}",
                    "App storage available · ${android.os.StatFs(filesDir.path).availableBytes / (1024*1024)} MiB",
                    "Quarantined ${h.quarantined} · Revoked ${h.blocked}",
                    "Oldest unacknowledged · $age",
                    "Last acknowledgment · ${h.lastAck?.let(java.time.Instant::ofEpochMilli) ?: "None"}",
                    "Last upload error · ${QueueDiagnostics.lastError(this) ?: h.error ?: "None"}").joinToString("\n")
            }
        }
        DeveloperPanel.link(this)
        button("Notification access settings and consent") { welcome() }
    }

    private fun refreshDeviceStatus() {
        val display = statusText ?: return
        val granted = checkNotNull(getSystemService(NotificationManager::class.java))
            .isNotificationListenerAccessGranted(ComponentName(this, BridgeListener::class.java))
        val caps = network.getNetworkCapabilities(network.activeNetwork)
        val internet = when {
            caps == null -> "Offline"
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) -> "Validated by Android"
            else -> "Network present, internet unconfirmed"
        }
        display.text = listOf(
            "Notification access · " + if (granted) "Granted" else "Off",
            "Listener · " + ListenerHealth.label(granted, ListenerHealth.connected.value == true),
            "Local device identity · $device",
            "Internet · $internet",
            "Cloud transmission · Disabled",
            UploadSchedule.status,
            ListenerHealth.captureIssue.value ?: if (QueueDiagnostics.captureGap(this)) "Prior storage failure; a capture gap is possible" else ""
        ).joinToString("\n\n")
    }
}
