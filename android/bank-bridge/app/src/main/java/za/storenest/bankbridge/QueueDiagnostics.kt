package za.storenest.bankbridge

import android.content.Context

object QueueDiagnostics {
    private fun prefs(c: Context) = c.getSharedPreferences("queue_health",Context.MODE_PRIVATE)
    fun error(c: Context, category: String) { prefs(c).edit().putString("last_error",category).apply() }
    fun lastError(c: Context) = prefs(c).getString("last_error",null)
    inline fun <T> persist(c: Context, write: () -> T): T {
        try { return write() } catch (failure: android.database.sqlite.SQLiteException) {
            storageFailure(c)
            throw failure
        }
    }
    fun captureGap(c: Context) = prefs(c).getBoolean("capture_gap",false)
    fun storageFailure(c: Context) {
        prefs(c).edit().putBoolean("capture_gap",true).putString("last_error","local_storage").apply()
        ListenerHealth.captureIssue.postValue("Local write failed; a capture gap is possible")
    }
}
