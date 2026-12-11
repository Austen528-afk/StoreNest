package za.storenest.bankbridge

import android.content.Context
import androidx.work.*
import java.util.concurrent.TimeUnit
import kotlin.random.Random

object UploadSchedule {
    val status get() = if (LabTransport.enabled) "Synthetic loopback TLS · Available after enrollment" else "Synthetic upload · Disabled"
    private val network = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
    fun wake(c: Context) {
        if (!LabTransport.enabled) return
        WorkManager.getInstance(c).enqueueUniqueWork("synthetic-upload", ExistingWorkPolicy.KEEP,
            OneTimeWorkRequestBuilder<UploadWorker>().setConstraints(network).build())
    }
    fun recover(c: Context) {
        if (!LabTransport.enabled) return
        WorkManager.getInstance(c).enqueueUniquePeriodicWork("synthetic-recovery", ExistingPeriodicWorkPolicy.KEEP,
            PeriodicWorkRequestBuilder<UploadWake>(15,TimeUnit.MINUTES).setConstraints(network).build())
        wake(c)
    }
    fun next(c: Context, due: Long) {
        if (due > System.currentTimeMillis()) {
            WorkManager.getInstance(c).enqueueUniqueWork("synthetic-due", ExistingWorkPolicy.REPLACE,
                OneTimeWorkRequestBuilder<UploadWake>().setConstraints(network)
                    .setInitialDelay((due-System.currentTimeMillis()).coerceIn(1,86_400_000),TimeUnit.MILLISECONDS).build())
            return
        }
        // Append to the running drain. WorkManager persists this continuation across normal process death.
        WorkManager.getInstance(c).enqueueUniqueWork("synthetic-upload", ExistingWorkPolicy.APPEND_OR_REPLACE,
            OneTimeWorkRequestBuilder<UploadWorker>().setConstraints(network)
                .setInitialDelay((due-System.currentTimeMillis()).coerceIn(0,86_400_000),TimeUnit.MILLISECONDS).build())
    }
}
class UploadWake(c: Context,p: WorkerParameters): Worker(c,p) {
    override fun doWork(): Result { UploadSchedule.wake(applicationContext); return Result.success() }
}
class UploadWorker(c: Context,p: WorkerParameters): Worker(c,p) {
    override fun doWork(): Result {
        if (!LabTransport.enabled) return Result.success()
        val context = applicationContext
        return try {
            val box = BridgeDb.open(context).outbox()
            val binding = box.enrollment() ?: return Result.success()
            if (binding.state != "active") return Result.success()
            for (i in 1..12) {
                if (isStopped) break
                val row = box.claim(System.currentTimeMillis()) ?: break
                CaptureVariant.measuredAttempt?.invoke(row.id, System.currentTimeMillis())
                val result = try { LabTransport.upload(row,binding) }
                    catch (_: javax.net.ssl.SSLException) { UploadResult("auth_review","tls_identity") }
                    catch (_: java.security.GeneralSecurityException) { UploadResult("auth_review","device_key") }
                    catch (_: java.io.IOException) { UploadResult("retry","network") }
                    catch (_: IllegalArgumentException) { UploadResult("quarantined","invalid_local_body") }
                val now = System.currentTimeMillis()
                when(result.state) {
                    "retry" -> {
                        val ceiling = minOf(900_000L, 5000L shl row.attempts.coerceIn(0,8))
                        val delay = maxOf(Random.nextLong(ceiling/2,ceiling+1),result.delayMs)
                        box.defer(row,now+delay,result.reason!!,now,result.reason in setOf("rate_limit","storage_unavailable"))
                    }
                    "acknowledged" -> box.acknowledge(row,requireNotNull(result.receipt),now)
                    "auth_review" -> {
                        QueueDiagnostics.error(context,result.reason!!)
                        box.pauseAuth(row,now)
                        break
                    }
                    else -> box.finish(row.id,row.lease!!,result.state,0,result.reason,result.receipt,
                        if(result.receipt != null) now else null,now)
                }
                if (result.reason != null) QueueDiagnostics.error(context,result.reason)
            }
            val current = box.enrollment()
            if (current?.state == "active") box.nextDue()?.let { UploadSchedule.next(context,maxOf(it,current.notBefore)) }
            Result.success()
        } catch (_: android.database.sqlite.SQLiteException) {
            QueueDiagnostics.error(context,"local_storage")
            Result.retry()
        }
    }
}
