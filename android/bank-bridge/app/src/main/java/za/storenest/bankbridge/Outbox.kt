package za.storenest.bankbridge

import androidx.lifecycle.LiveData
import androidx.room.*
import androidx.sqlite.db.SupportSQLiteDatabase
import java.util.UUID

@Entity(tableName = "upload_queue", indices = [Index(value = ["receipt"], unique = true), Index(value = ["state","due"])])
data class UploadRow(@PrimaryKey val id: String, val bytes: ByteArray, val created: Long, val state: String,
    val attempts: Int, val due: Long, val lease: String?, val receipt: String?, val acknowledged: Long?,
    val error: String?, val changed: Long)

@Entity(tableName = "upload_enrollment")
data class Enrollment(@PrimaryKey val slot: Int = 1, val device: String, val fingerprint: String, val state: String, val notBefore: Long = 0)

data class QueueHealth(val pending: Int, val retryable: Int, val quarantined: Int, val blocked: Int,
    val leased: Int, val oldest: Long?, val lastAck: Long?, val error: String?, val enrollment: String?)

private const val HEALTH = """SELECT count(CASE WHEN state='queued' THEN 1 END) pending,
 count(CASE WHEN state='retry' THEN 1 END) retryable, count(CASE WHEN state='quarantined' THEN 1 END) quarantined,
 count(CASE WHEN state='revoked' THEN 1 END) blocked, count(CASE WHEN state='leased' THEN 1 END) leased,
 min(CASE WHEN acknowledged IS NULL THEN created END) oldest, max(acknowledged) lastAck,
 (SELECT error FROM upload_queue WHERE error IS NOT NULL ORDER BY changed DESC LIMIT 1) error,
 (SELECT state FROM upload_enrollment WHERE slot=1) enrollment FROM upload_queue"""

@Dao
abstract class Outbox {
    @Query(HEALTH) abstract fun heartbeat(): QueueHealth
    @Query(HEALTH) abstract fun observe(): LiveData<QueueHealth>
    @Query("SELECT * FROM upload_enrollment WHERE slot=1") abstract fun enrollment(): Enrollment?
    @Insert(onConflict = OnConflictStrategy.REPLACE) protected abstract fun save(binding: Enrollment)
    @Transaction open fun enroll(binding: Enrollment) {
        val old = enrollment()
        require(old == null || (old.device == binding.device && old.state != "revoked"))
        require(binding.slot == 1 && binding.state == "active")
        save(binding)
    }
    @Query("UPDATE upload_enrollment SET state=:state WHERE slot=1 AND state!='revoked'")
    protected abstract fun changeEnrollment(state: String)
    @Transaction open fun resumeReviewed(fingerprint: String) {
        val binding = requireNotNull(enrollment())
        require(binding.state == "auth_review" && binding.fingerprint == fingerprint)
        changeEnrollment("active")
    }
    @Query("""UPDATE upload_queue SET state='revoked',lease=NULL,error='revoked',changed=:now
        WHERE state IN ('queued','retry','leased')""") protected abstract fun blockRows(now: Long)
    @Transaction open fun confirmRevoked(device: String, now: Long) {
        require(enrollment()?.device == device)
        changeEnrollment("revoked")
        blockRows(now)
    }
    @Query("""SELECT * FROM upload_queue WHERE state IN ('queued','retry','leased') AND due<=:now
        ORDER BY due,created,id LIMIT 1""") protected abstract fun candidate(now: Long): UploadRow?
    @Query("UPDATE upload_queue SET state='leased', lease=:token,due=:until,attempts=attempts+1 WHERE id=:id")
    protected abstract fun markLease(id: String, token: String, until: Long)
    @Transaction open fun claim(now: Long): UploadRow? {
        val binding = enrollment() ?: return null
        if (binding.state != "active" || binding.notBefore > now) return null
        val row = candidate(now) ?: return null
        val token = UUID.randomUUID().toString()
        markLease(row.id, token, now + 90_000)
        return row.copy(lease = token, attempts = row.attempts + 1, state = "leased")
    }
    @Query("""UPDATE upload_queue SET state=:state, due=:due, lease=NULL, error=:error,
        receipt=:receipt, acknowledged=:ack, changed=:now WHERE id=:id AND state='leased' AND lease=:token""")
    abstract fun finish(id: String, token: String, state: String, due: Long, error: String?,
        receipt: String?, ack: Long?, now: Long): Int
    @Query("UPDATE upload_enrollment SET notBefore=max(notBefore,:due) WHERE slot=1")
    protected abstract fun cooldown(due: Long)
    @Transaction open fun defer(row: UploadRow, due: Long, category: String, now: Long, global: Boolean) {
        if (finish(row.id, row.lease!!, "retry", due, category, null, null, now) == 1 && global) cooldown(due)
    }
    @Query("SELECT id FROM upload_queue WHERE receipt=:receipt") protected abstract fun receiptOwner(receipt: String): String?
    @Transaction open fun acknowledge(row: UploadRow, receipt: String, now: Long) {
        val owner = receiptOwner(receipt)
        if (owner != null && owner != row.id) {
            finish(row.id,row.lease!!,"quarantined",0,"receipt_conflict",null,null,now)
        } else finish(row.id,row.lease!!,"acknowledged",0,null,receipt,now,now)
    }
    @Transaction open fun pauseAuth(row: UploadRow, now: Long) {
        if (finish(row.id, row.lease!!, "retry", now, "auth_review", null, null, now) == 1) changeEnrollment("auth_review")
    }
    @Query("SELECT min(due) FROM upload_queue WHERE state IN ('queued','retry','leased')") abstract fun nextDue(): Long?
}

object OutboxSchema {
    private const val INITIAL = """CASE WHEN (SELECT state FROM upload_enrollment WHERE slot=1)='revoked'
        THEN 'revoked' ELSE 'queued' END"""
    private const val NOW = "(CAST(strftime('%s','now') AS INTEGER)*1000)"
    fun triggers(db: SupportSQLiteDatabase) {
        db.execSQL("""CREATE TRIGGER add_upload AFTER INSERT ON synthetic_queue BEGIN
            INSERT INTO upload_queue(id,bytes,created,state,attempts,due,changed) VALUES(
            NEW.id,CAST(NEW.body AS BLOB),$NOW,$INITIAL,0,0,$NOW); END""")
        db.execSQL("""CREATE TRIGGER conflict_upload BEFORE INSERT ON synthetic_queue
            WHEN EXISTS(SELECT 1 FROM synthetic_queue WHERE id=NEW.id AND body!=NEW.body) BEGIN
            UPDATE upload_queue SET state='quarantined',lease=NULL,error='id_conflict',changed=$NOW WHERE id=NEW.id; END""")
        db.execSQL("""CREATE TRIGGER revision_upload AFTER UPDATE ON synthetic_observations
            WHEN NEW.reason='REVISION_CONFLICT' BEGIN UPDATE upload_queue SET state='quarantined',
            lease=NULL,error='revision_conflict',changed=$NOW WHERE id=NEW.evidenceId; END""")
    }
    fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("""CREATE TABLE upload_enrollment(slot INTEGER NOT NULL PRIMARY KEY,device TEXT NOT NULL,
            fingerprint TEXT NOT NULL,state TEXT NOT NULL,notBefore INTEGER NOT NULL)""")
        db.execSQL("""CREATE TABLE upload_queue(id TEXT NOT NULL PRIMARY KEY,bytes BLOB NOT NULL,created INTEGER NOT NULL,
            state TEXT NOT NULL,attempts INTEGER NOT NULL,due INTEGER NOT NULL,lease TEXT,receipt TEXT,
            acknowledged INTEGER,error TEXT,changed INTEGER NOT NULL)""")
        db.execSQL("CREATE UNIQUE INDEX index_upload_queue_receipt ON upload_queue(receipt)")
        db.execSQL("CREATE INDEX index_upload_queue_state_due ON upload_queue(state,due)")
        db.execSQL("""INSERT INTO upload_queue(id,bytes,created,state,attempts,due,changed,error)
            SELECT q.id,CAST(q.body AS BLOB),coalesce(CAST(strftime('%s',q.captured) AS INTEGER)*1000,$NOW),
            CASE WHEN o.reason='REVISION_CONFLICT' THEN 'quarantined' ELSE 'queued' END,0,0,$NOW,
            CASE WHEN o.reason='REVISION_CONFLICT' THEN 'revision_conflict' END
            FROM synthetic_queue q LEFT JOIN synthetic_observations o ON o.evidenceId=q.id""")
        triggers(db)
    }
}
