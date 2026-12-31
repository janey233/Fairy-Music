package music.fairy.db

import android.content.Context
import androidx.room.*
import kotlinx.coroutines.flow.Flow
import music.fairy.domain.Track

@Entity(tableName = "tracks")
data class StoredTrack(
    @PrimaryKey val key: String,
    val platform: String,
    val trackId: String,
    val title: String,
    val artist: String,
    val album: String,
    val cover: String,
    val durationMs: Long,
    val url: String,
    val lyric: String,
    val tlyric: String,
    val updatedAt: Long,
)

@Entity(tableName = "bookmarks", primaryKeys = ["kind", "listName", "trackKey"])
data class Bookmark(
    val kind: String, // favorite | history | playlist
    val listName: String,
    val trackKey: String,
    val position: Int,
    val updatedAt: Long,
)

@Dao
interface MusicDao {
    @Query("SELECT t.* FROM tracks t INNER JOIN bookmarks b ON t.key = b.trackKey WHERE b.kind = :kind AND (:listName = '' OR b.listName = :listName) ORDER BY b.position DESC, b.updatedAt DESC")
    fun observeByKind(kind: String, listName: String = ""): Flow<List<StoredTrack>>

    @Query("SELECT * FROM bookmarks WHERE kind = :kind AND trackKey = :trackKey LIMIT 1")
    suspend fun findBookmark(kind: String, trackKey: String): Bookmark?

    @Query("SELECT DISTINCT listName FROM bookmarks WHERE kind = 'playlist'")
    fun observePlaylistNames(): Flow<List<String>>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertTrack(t: StoredTrack)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertBookmark(b: Bookmark)

    @Query("DELETE FROM bookmarks WHERE kind = :kind AND trackKey = :trackKey")
    suspend fun deleteBookmark(kind: String, trackKey: String)

    @Query("DELETE FROM bookmarks WHERE kind = 'playlist' AND listName = :listName AND trackKey = :trackKey")
    suspend fun removeFromPlaylist(listName: String, trackKey: String)

    @Query("SELECT MAX(position) FROM bookmarks WHERE kind = :kind AND listName = :listName")
    suspend fun maxPosition(kind: String, listName: String): Int?

    @Query("SELECT t.* FROM tracks t INNER JOIN bookmarks b ON t.key = b.trackKey WHERE b.kind = :kind AND b.listName = :listName ORDER BY b.position ASC")
    suspend fun listByKindOnce(kind: String, listName: String): List<StoredTrack>
}

@Database(entities = [StoredTrack::class, Bookmark::class], version = 1, exportSchema = false)
abstract class FairyDatabase : RoomDatabase() {
    abstract fun dao(): MusicDao

    companion object {
        @Volatile private var instance: FairyDatabase? = null
        fun get(context: Context): FairyDatabase = instance ?: synchronized(this) {
            instance ?: Room.databaseBuilder(context.applicationContext, FairyDatabase::class.java, "fairy_mobile.db")
                .fallbackToDestructiveMigration()
                .build().also { instance = it }
        }
    }
}

fun Track.toStored() = StoredTrack(
    key = key, platform = platform, trackId = id, title = title, artist = artist,
    album = album, cover = cover, durationMs = durationMs, url = url, lyric = lyric, tlyric = tlyric,
    updatedAt = System.currentTimeMillis(),
)

fun StoredTrack.toDomain() = Track(
    id = trackId, platform = platform, title = title, artist = artist, album = album,
    cover = cover, durationMs = durationMs, url = url, lyric = lyric, tlyric = tlyric,
)
