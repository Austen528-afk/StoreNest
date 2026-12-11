package za.storenest.bankbridge

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.ComponentName
import android.os.Debug
import android.os.Process
import android.os.StatFs
import android.os.SystemClock
import android.service.notification.NotificationListenerService
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Test

class BurstTest {
    @Test fun measure() {
        val c = InstrumentationRegistry.getInstrumentation().targetContext
        check(c.packageName.endsWith(".lab") && LabTransport.enabled)
        val plan = JSONArray(File(c.cacheDir,"burst-plan.json").readText())
        require(plan.length() in 1..1000)
        val db = BridgeDb.open(c)
        val manager = c.getSystemService(NotificationManager::class.java)
        val channel = "bridge_stress"
        manager.createNotificationChannel(NotificationChannel(channel,"Synthetic load",NotificationManager.IMPORTANCE_LOW))
        NotificationListenerService.requestRebind(ComponentName(c,BridgeListener::class.java))
        val bindEnd = SystemClock.elapsedRealtime()+15000
        while (ListenerHealth.connected.value!=true && SystemClock.elapsedRealtime()<bindEnd) Thread.sleep(100)
        check(ListenerHealth.connected.value==true)
        val captured = ConcurrentHashMap<String,List<Long>>()
        val attempts = ConcurrentHashMap<String,MutableList<Long>>()
        val ids = mutableListOf<String>()
        val cpu = Process.getElapsedCpuTime()
        var peakBytes = 0L
        var peakPss = 0L
        var peakBacklog = 0
        var minFree = Long.MAX_VALUE
        val file = c.getDatabasePath("synthetic.db")
        fun sample() {
            peakBytes = maxOf(peakBytes,listOf(file,File(file.path+"-wal"),File(file.path+"-shm")).sumOf { it.length() })
            peakPss = maxOf(peakPss,Debug.getPss())
            minFree = minOf(minFree,StatFs(c.filesDir.path).availableBytes)
            val health = db.outbox().heartbeat()
            peakBacklog = maxOf(peakBacklog,health.pending+health.leased+health.retryable)
        }
        CaptureVariant.measuredCapture = { occurrence, callback, start, commit, scheduled ->
            captured.putIfAbsent(occurrence,listOf(callback,start,commit,scheduled))
        }
        CaptureVariant.measuredAttempt = { id,time -> attempts.computeIfAbsent(id) {
            java.util.Collections.synchronizedList(mutableListOf<Long>())
        }.add(time) }
        try {
            sample()
            // Distinct slots avoid update coalescing. Bound outstanding tray entries.
            for (index in 0 until plan.length()) {
                val observation = plan.getJSONObject(index)
                val occurrence = UUID.randomUUID().toString()
                ids.add(occurrence)
                val cents = observation.getInt("cents")
                val amount = "%d.%02d".format(java.util.Locale.ROOT,cents/100,cents%100)
                val note = Notification.Builder(c,channel).setSmallIcon(android.R.drawable.ic_dialog_info)
                    .setContentTitle(FixtureParser.TITLE)
                    .setContentText("CREDIT|ZAR|"+amount+"|"+observation.getString("reference"))
                    .addExtras(android.os.Bundle().apply {putString(CaptureVariant.INSTANCE,occurrence)}).build()
                manager.notify(index+1000,note)
                if (index%12==11 || index==plan.length()-1) {
                    val first=index-index%12
                    val deadline=SystemClock.elapsedRealtime()+20000
                    while ((first..index).any { !captured.containsKey(ids[it]) } && SystemClock.elapsedRealtime()<deadline) Thread.sleep(25)
                    for (slot in first..index) manager.cancel(slot+1000)
                    sample()
                }
            }
            val result = JSONArray()
            val end = SystemClock.elapsedRealtime()+180000+plan.length()*1000L
            while (true) {
                sample()
                val h=db.outbox().heartbeat()
                if (h.pending+h.leased+h.retryable==0 || SystemClock.elapsedRealtime()>=end) break
                Thread.sleep(750)
            }
            for ((index,occurrence) in ids.withIndex()) {
                val times = captured[occurrence] ?: continue
                val observation=db.observations().get(occurrence) ?: continue
                db.openHelper.readableDatabase.query("SELECT id,bytes,receipt,acknowledged,state,attempts FROM upload_queue WHERE id=?",arrayOf(observation.evidenceId)).use {
                    check(it.moveToFirst())
                    val id=it.getString(0)
                    val digest=MessageDigest.getInstance("SHA-256").digest(it.getBlob(1)).joinToString("") { byte->"%02x".format(byte) }
                    result.put(JSONObject().put("index",index).put("id",id).put("digest",digest)
                        .put("receipt",it.getString(2)).put("ack",it.getLong(3)).put("state",it.getString(4))
                        .put("attemptCount",it.getInt(5)).put("attempts",JSONArray(attempts[id]?.toList() ?: emptyList<Long>()))
                        .put("capture",JSONArray(times)))
                }
            }
            File(c.cacheDir,"burst-result.json").writeText(JSONObject().put("rows",result).put("posted",ids.size)
                .put("cpuMs",Process.getElapsedCpuTime()-cpu).put("peakRoomBytes",peakBytes)
                .put("peakPssKiB",peakPss).put("minFreeBytes",minFree).put("peakBacklog",peakBacklog).toString())
        } finally {
            CaptureVariant.measuredCapture=null
            CaptureVariant.measuredAttempt=null
        }
    }
}
