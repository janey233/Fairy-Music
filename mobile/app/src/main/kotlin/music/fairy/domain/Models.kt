package music.fairy.domain

import org.json.JSONObject

data class Track(
    val id: String,
    val platform: String,
    val title: String,
    val artist: String,
    val album: String = "",
    val cover: String = "",
    val durationMs: Long = 0L,
    val url: String = "",
    val lyric: String = "",
    val tlyric: String = "",
    val referer: String = "",
) {
    val key: String get() = platform + ":" + id

    fun toJson(): JSONObject = JSONObject()
        .put("uid", key)
        .put("platform", platform)
        .put("id", id)
        .put("title", title)
        .put("artist", artist)
        .put("album", album)
        .put("cover", cover)
        .put("duration", durationMs / 1000)

    companion object {
        fun fromJson(o: JSONObject?): Track? {
            if (o == null) return null
            val id = o.optString("id", "")
            val title = o.optString("title", "")
            if (id.isEmpty() && title.isEmpty()) return null
            val platform = o.optString("platform", "netease").ifBlank { "netease" }
            val durSec = o.optDouble("duration", 0.0)
            val durMs = if (durSec in 1.0..200000.0) (durSec * 1000).toLong() else durSec.toLong()
            return Track(
                id = id,
                platform = platform,
                title = title.ifBlank { id },
                artist = o.optString("artist", ""),
                album = o.optString("album", ""),
                cover = o.optString("cover", ""),
                durationMs = durMs,
            )
        }
    }
}

enum class PlayMode { SEQUENCE, LOOP, SINGLE, SHUFFLE }
