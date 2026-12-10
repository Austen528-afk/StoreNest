package za.storenest.bankbridge

import android.content.Context
import androidx.room.*
import androidx.work.Worker
import androidx.work.WorkerParameters

// Only the debug generator inserts into this table. No bank evidence is stored.
@Entity(tableName = "synthetic_queue")
data class TestRow(@PrimaryKey val id: String, val body: String, val captured: String)

@Dao
abstract class LocalQueue {
    @Insert(onConflict = OnConflictStrategy.IGNORE)
    abstract fun insert(row: TestRow): Long
    @Query("SELECT * FROM synthetic_queue WHERE id = :id")
    abstract fun find(id: String): TestRow?
    @Query("SELECT count(*) FROM synthetic_queue")
    abstract fun count(): Int
    @Query("SELECT * FROM synthetic_queue ORDER BY rowid DESC LIMIT 1")
    abstract fun last(): TestRow?

    @Transaction
    open fun record(row: TestRow): String {
        if (insert(row) != -1L) return "Stored"
        return if (find(row.id) == row) "Duplicate ignored" else "Conflicting ID rejected"
    }
}

@Database(entities = [TestRow::class, FixtureObservation::class, UploadRow::class, Enrollment::class], version = 3, exportSchema = false)
abstract class BridgeDb : RoomDatabase() {
    abstract fun queue(): LocalQueue
    abstract fun outbox(): Outbox
    abstract fun observations(): FixtureObservations
    companion object {
        private val addObservations = object : androidx.room.migration.Migration(1, 2) {
            override fun migrate(db: androidx.sqlite.db.SupportSQLiteDatabase) {
                db.execSQL("""CREATE TABLE synthetic_observations (instance TEXT NOT NULL PRIMARY KEY,
                    evidenceId TEXT NOT NULL, cents INTEGER NOT NULL, reference TEXT, reason TEXT NOT NULL,
                    review INTEGER NOT NULL)""")
            }
        }
        private var instance: BridgeDb? = null
        @Synchronized fun open(context: Context): BridgeDb =
            instance ?: builder(context,"synthetic.db").build().also { instance = it }
        internal fun builder(context: Context, name: String) =
            Room.databaseBuilder(context.applicationContext, BridgeDb::class.java, name)
                .addMigrations(addObservations, object : androidx.room.migration.Migration(2, 3) {
                    override fun migrate(db: androidx.sqlite.db.SupportSQLiteDatabase) = OutboxSchema.migrate(db)
                }).addCallback(object : RoomDatabase.Callback() {
                    override fun onCreate(db: androidx.sqlite.db.SupportSQLiteDatabase) = OutboxSchema.triggers(db)
                })
    }
}

// Local read-only health job. Upload scheduling, leases and retry states belong to Step 5.
class QueueHealthWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result = try {
        BridgeDb.open(applicationContext).queue().count()
        Result.success()
    } catch (_: android.database.sqlite.SQLiteException) {
        if (runAttemptCount < 3) Result.retry() else Result.failure()
    }
}
