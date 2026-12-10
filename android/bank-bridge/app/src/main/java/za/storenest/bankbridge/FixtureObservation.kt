package za.storenest.bankbridge

import androidx.room.*

/** Synthetic provenance stays outside the wire contract, including across process restarts. */
@Entity(tableName = "synthetic_observations")
data class FixtureObservation(@PrimaryKey val instance: String, val evidenceId: String,
    val cents: Long, val reference: String?, val reason: String, val review: Boolean)

@Dao
interface FixtureObservations {
    @Query("SELECT * FROM synthetic_observations WHERE instance = :id")
    fun get(id: String): FixtureObservation?
    @Insert fun insert(observation: FixtureObservation)
    @Query("UPDATE synthetic_observations SET review = 1, reason = :reason WHERE instance = :id")
    fun hold(id: String, reason: String)
}
