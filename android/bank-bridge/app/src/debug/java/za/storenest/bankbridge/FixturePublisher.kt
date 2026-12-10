package za.storenest.bankbridge

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import java.util.UUID

object FixturePublisher {
    fun post(a: BridgeActivity) {
        if (Build.VERSION.SDK_INT >= 33 && a.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED) {
            a.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 3)
            a.notice("After granting access, tap again to post the synthetic fixture.")
            return
        }
        val manager = checkNotNull(a.getSystemService(NotificationManager::class.java))
        val channel = "synthetic_v1"
        manager.createNotificationChannel(NotificationChannel(channel, "Synthetic parser tests",
            NotificationManager.IMPORTANCE_LOW))
        val occurrence = UUID.randomUUID().toString()
        val fixture = Notification.Builder(a, channel).setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(FixtureParser.TITLE).setContentText("CREDIT|ZAR|30.01|SN0123456789ABCD")
            .addExtras(Bundle().apply { putString(CaptureVariant.INSTANCE, occurrence) }).build()
        // Reuse the same Android slot deliberately. Each press creates a distinct synthetic occurrence.
        manager.notify(35, fixture)
        a.notice("Posted synthetic R30.01 fixture")
    }
}
