package za.storenest.bankbridge

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager

/** Registered only by the disposable TLS lab manifest. */
class UploadBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (!LabTransport.enabled || intent.action != Intent.ACTION_BOOT_COMPLETED) return
        val completion = goAsync()
        try {
            val request = OneTimeWorkRequestBuilder<UploadWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            val operation = WorkManager.getInstance(context)
                .enqueueUniqueWork("synthetic-upload", ExistingWorkPolicy.KEEP, request)
            operation.result.addListener({ completion.finish() }, context.mainExecutor)
        } catch (error: RuntimeException) {
            completion.finish()
            throw error
        }
    }
}
