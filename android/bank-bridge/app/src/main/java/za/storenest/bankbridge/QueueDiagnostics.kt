package za.storenest.bankbridge

import android.content.Context

object QueueDiagnostics {
    private fun prefs(c: Context) = c.getSharedPreferences("queue_health",Context.MODE_PRIVATE)
    fun error(c: Context, category: String) { prefs(c).edit().putString("last_error",category).apply() }
    fun lastError(c: Context) = prefs(c).getString("last_error",null)
    fun storageFailure(c: Context) {
        error(c,"local_storage")
        ListenerHealth.captureIssue.postValue("Local write failed; a capture gap is possible")
    }
}
