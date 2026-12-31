package music.fairy.providers

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import music.fairy.domain.LyricClock
import music.fairy.domain.LyricLine
import music.fairy.domain.Track
import music.fairy.domain.TrackMatch
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.FormBody
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

interface MusicProvider {
    val id: String
    val label: String
    suspend fun search(keyword: String, page: Int = 1): List<Track>
    suspend fun resolveStream(track: Track): Track
    suspend fun lyric(track: Track): Pair<String, String>
}

object Http {
    val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .build()
    const val UA = "Mozilla/5.0 (Linux; Android 12; FairyMusic) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36"

    suspend fun get(url: String, referer: String = "https://music.163.com/"): String = withContext(Dispatchers.IO) {
        val b = Request.Builder().url(url).header("User-Agent", UA)
        if (referer.isNotEmpty()) b.header("Referer", referer)
        client.newCall(b.build()).execute().use { resp ->
            val body = resp.body?.string() ?: ""
            if (!resp.isSuccessful) throw RuntimeException("HTTP " + resp.code)
            body
        }
    }

    suspend fun postForm(url: String, params: Map<String, String>, referer: String = "https://music.163.com/"): String = withContext(Dispatchers.IO) {
        val fb = FormBody.Builder().apply { for ((k, v) in params) add(k, v) }.build()
        val req = Request.Builder().url(url).post(fb).header("User-Agent", UA).header("Referer", referer).build()
        client.newCall(req).execute().use { resp ->
            val body = resp.body?.string() ?: ""
            if (!resp.isSuccessful) throw RuntimeException("HTTP " + resp.code)
            body
        }
    }

    suspend fun postJson(url: String, json: String, referer: String): String = withContext(Dispatchers.IO) {
        val rb = json.toRequestBody("application/json; charset=utf-8".toMediaType())
        val req = Request.Builder().url(url).post(rb).header("User-Agent", UA).header("Referer", referer).build()
        client.newCall(req).execute().use { resp ->
            val body = resp.body?.string() ?: ""
            if (!resp.isSuccessful) throw RuntimeException("HTTP " + resp.code)
            body
        }
    }

    suspend fun raw(url: String, method: String = "GET", headers: Map<String, String> = emptyMap(), jsonBody: String? = null): String = withContext(Dispatchers.IO) {
        val b = Request.Builder().url(url)
        for ((k, v) in headers) b.header(k, v)
        if (method == "POST") {
            val rb = (jsonBody ?: "").toRequestBody("application/json; charset=utf-8".toMediaType())
            b.post(rb)
        } else b.get()
        client.newCall(b.build()).execute().use { resp ->
            val body = resp.body?.string() ?: ""
            if (!resp.isSuccessful) throw RuntimeException("HTTP " + resp.code)
            body
        }
    }

    fun decodeHtmlEntities(s: String): String {
        var out = s
        val numeric = Regex("&#(x?[0-9a-fA-F]+);")
        out = numeric.replace(out) { m ->
            val hex = m.groupValues[1]
            val code = try { if (hex.startsWith("x", true)) hex.drop(1).toInt(16) else hex.toInt() } catch (_: Throwable) { -1 }
            if (code > 0) code.toChar().toString() else m.value
        }
        return out.replace("&quot;", "\"").replace("&apos;", "'").replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
    }

    fun enc(s: String): String = URLEncoder.encode(s, "UTF-8")
}

class NeteaseProvider : MusicProvider {
    override val id = "netease"
    override val label = "网易云"

    override suspend fun search(keyword: String, page: Int): List<Track> {
        val body = Http.postForm("https://music.163.com/api/cloudsearch/pc", mapOf("s" to keyword, "type" to "1", "limit" to "24", "offset" to ((page - 1) * 24).toString()))
        val arr = JSONObject(body).optJSONObject("result")?.optJSONArray("songs") ?: return emptyList()
        return (0 until arr.length()).mapNotNull { i ->
            val s = arr.optJSONObject(i) ?: return@mapNotNull null
            val artists = s.optJSONArray("ar")
            val artist = if (artists != null) (0 until artists.length()).joinToString("/") { j -> artists.optJSONObject(j)?.optString("name") ?: "" } else ""
            Track(
                id = s.optString("id"), platform = id, title = s.optString("name"), artist = artist,
                album = s.optJSONObject("al")?.optString("name") ?: "",
                cover = s.optJSONObject("al")?.optString("picUrl") ?: "",
                durationMs = s.optLong("dt", 0L),
            )
        }
    }

    override suspend fun resolveStream(track: Track): Track {
        val urlStr = "https://music.163.com/api/song/enhance/player/url?ids=[" + Http.enc(track.id) + "]&br=320000"
        val body = Http.get(urlStr)
        val data = JSONObject(body).optJSONArray("data")
        val item = if (data != null && data.length() > 0) data.optJSONObject(0) else null
        var url = item?.optString("url") ?: ""
        // 返回音频时长明显短于原曲即视为 VIP 试听片段（通常约 30 秒），交给跨源换源处理
        val streamMs = item?.optLong("time", 0L) ?: 0L
        val hasTrialFlag = item?.optJSONObject("freeTrialInfo") != null
        if (track.durationMs > 45000L && (hasTrialFlag || (streamMs in 1 until (track.durationMs * 0.65).toLong()))) {
            throw RuntimeException("网易云当前音源为试听片段，尝试跨源完整音源")
        }
        if (url.startsWith("http://")) url = url.replaceFirst("http://", "https://")
        if (url.isBlank()) {
            // 免登录 outer 链接对 VIP 曲只会给 30 秒试听，长曲直接交给跨源换源
            if (track.durationMs > 45000L) throw RuntimeException("网易云无完整直链，尝试跨源换源")
            url = "https://music.163.com/song/media/outer/url?id=" + Http.enc(track.id) + ".mp3"
        }
        return track.copy(url = url)
    }

    override suspend fun lyric(track: Track): Pair<String, String> {
        val body = Http.get("https://music.163.com/api/song/lyric?id=" + Http.enc(track.id) + "&lv=1&kv=1&tv=-1")
        val o = JSONObject(body)
        return Pair(o.optJSONObject("lrc")?.optString("lyric") ?: "", o.optJSONObject("tlyric")?.optString("lyric") ?: "")
    }
}

class QqProvider : MusicProvider {
    override val id = "qq"
    override val label = "QQ音乐"

    override suspend fun search(keyword: String, page: Int): List<Track> {
        val url = "https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=" + Http.enc(keyword) + "&format=json&n=24&p=" + page + "&cr=1&new_json=1"
        val body = Http.get(url, "https://y.qq.com/")
        val list = JSONObject(body).optJSONObject("data")?.optJSONObject("song")?.optJSONArray("list") ?: return emptyList()
        return (0 until list.length()).mapNotNull { i ->
            val s = list.optJSONObject(i) ?: return@mapNotNull null
            val singerArr = s.optJSONArray("singer")
            val artist = if (singerArr != null) (0 until singerArr.length()).joinToString("/") { j -> singerArr.optJSONObject(j)?.optString("name") ?: "" } else s.optString("singer")
            val alb = s.optJSONObject("album")
            val albMid = alb?.optString("mid") ?: ""
            val albName = alb?.optString("name") ?: s.optString("albumname")
            val dur = s.optLong("interval", 0L) * 1000
            Track(
                id = s.optString("mid"), platform = id, title = s.optString("name"), artist = artist,
                album = albName, cover = if (albMid.isNotBlank()) "https://y.gtimg.cn/music/photo_new/T002R300x300M000" + albMid + ".jpg" else "",
                durationMs = dur,
            )
        }
    }

    override suspend fun resolveStream(track: Track): Track {
        val payload = JSONObject().put("req_0", JSONObject()
            .put("module", "vkey.GetVkeyServer")
            .put("method", "CgiGetVkey")
            .put("param", JSONObject().put("guid", "2024061201").put("songmid", JSONArray().put(track.id)).put("songtype", JSONArray().put(0)).put("uin", "0").put("loginflag", 1).put("platform", "20"))).toString()
        val body = Http.postJson("https://u.y.qq.com/cgi-bin/musicu.fcg?format=json", payload, "https://y.qq.com/")
        val data = JSONObject(body).optJSONObject("req_0")?.optJSONObject("data")
        val info = data?.optJSONArray("midurlinfo")?.optJSONObject(0)
        val purl = info?.optString("purl") ?: ""
        val sipArr = data?.optJSONArray("sip")
        val sip = if (sipArr != null && sipArr.length() > 0) sipArr.optString(0) else "https://dl.stream.qqmusic.qq.com/"
        if (purl.isBlank()) throw RuntimeException("QQ 音源需要登录或暂无权限")
        return track.copy(url = if (purl.startsWith("http")) purl else sip + purl)
    }

    override suspend fun lyric(track: Track): Pair<String, String> {
        val body = Http.get("https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=" + Http.enc(track.id) + "&format=json&nobase64=1&g_tk=5381", "https://y.qq.com/portal/player.html")
        val o = JSONObject(body)
        return Http.decodeHtmlEntities(o.optString("lyric", "")) to Http.decodeHtmlEntities(o.optString("trans", ""))
    }
}

class KugouProvider : MusicProvider {
    override val id = "kugou"
    override val label = "酷狗音乐"

    override suspend fun search(keyword: String, page: Int): List<Track> {
        val url = "https://songsearch.kugou.com/song_search_v2?keyword=" + Http.enc(keyword) + "&page=" + page + "&pagesize=24&platform=WebFilter&filter=2&iscorrection=1&privilege_filter=0"
        val body = Http.get(url, "https://www.kugou.com/")
        val list = JSONObject(body).optJSONObject("data")?.optJSONArray("lists") ?: return emptyList()
        return (0 until list.length()).mapNotNull { i ->
            val s = list.optJSONObject(i) ?: return@mapNotNull null
            val hash = s.optString("FileHash").ifBlank { s.optString("filehash") }
            if (hash.isBlank()) return@mapNotNull null
            val name = s.optString("SongName").ifBlank { s.optString("songname") }.ifBlank { s.optString("FileName") }
            val cleanName = name.replace(Regex("<[^>]+>"), "")
            Track(
                id = hash, platform = id, title = cleanName,
                artist = s.optString("SingerName").ifBlank { s.optString("singername") },
                album = s.optString("AlbumName"),
                cover = s.optString("Img").replace("{size}", "400").replace("http://", "https://"),
                durationMs = s.optLong("Duration") * 1000L,
            )
        }
    }

    override suspend fun resolveStream(track: Track): Track {
        val body = Http.get("https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=" + Http.enc(track.id), "https://m.kugou.com/")
        val o = JSONObject(body)
        fun firstHttpUrl(any: Any?): String {
            when (any) {
                is String -> return any.trim()
                is org.json.JSONArray -> {
                    for (i in 0 until any.length()) {
                        val s = firstHttpUrl(any.opt(i))
                        if (s.startsWith("http")) return s
                    }
                }
            }
            return ""
        }
        var url = firstHttpUrl(o.opt("url"))
        if (url.isBlank()) url = firstHttpUrl(o.opt("backup_url"))
        if (url.startsWith("http://")) url = url.replaceFirst("http://", "https://")
        if (!url.startsWith("https://")) throw RuntimeException("酷狗音源暂无有效播放地址")
        val timelength = o.optLong("timelength", 0L)
        if (track.durationMs > 45000L && timelength in 1 until (track.durationMs * 0.65).toLong()) {
            throw RuntimeException("酷狗当前音源为试听片段")
        }
        val cover = o.optString("imgUrl", track.cover).replace("{size}", "400").replace("http://", "https://")
        return track.copy(url = url, cover = cover)
    }

    override suspend fun lyric(track: Track): Pair<String, String> {
        val search = "https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=" + Http.enc(track.title) + "&duration=" + track.durationMs + "&hash=" + Http.enc(track.id)
        val body = Http.get(search, "https://www.kugou.com/")
        val cand = JSONObject(body).optJSONArray("candidates")?.optJSONObject(0) ?: return "" to ""
        val dl = "https://lyrics.kugou.com/download?ver=1&client=pc&id=" + Http.enc(cand.optString("id")) + "&accesskey=" + Http.enc(cand.optString("accesskey")) + "&fmt=lrc&charset=utf8"
        val dBody = Http.get(dl, "https://www.kugou.com/")
        val content = JSONObject(dBody).optString("content", "")
        return content to ""
    }
}

/** 汽水音乐：与桌面端 qishui.js 同源——PC 签名搜索 + 公开 SEO 接口免登录取未加密 m4a 完整流，跨源 VIP 兜底 */
class QishuiProvider : MusicProvider {
    override val id = "qishui"
    override val label = "汽水音乐"

    private val pcBase = "https://api.qishui.com"
    private val appBase = "https://beta-luna.douyin.com"
    private val signerUrl = "http://103.236.75.83:8899/sign"
    private val signerToken = "b356ad402bc31ee9e5a99cfdbf41eaa39961a562251c3359"
    private val pcAgent = "LunaPC/3.3.0(359450208)"
    private val browserUa = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36"

    private fun enc(s: String): String = URLEncoder.encode(s, "UTF-8")

    private suspend fun signedGet(path: String, extraParams: List<Pair<String, String>>): String {
        val ts = System.currentTimeMillis()
        val dev = ts.toString()
        val baseParams = linkedMapOf(
            "aid" to "386088", "app_name" to "luna_pc", "region" to "cn", "geo_region" to "cn",
            "os_region" to "cn", "sim_region" to "", "device_id" to dev, "cdid" to "", "iid" to (ts + 1).toString(),
            "version_name" to "3.3.0", "version_code" to "30030000", "channel" to "official", "build_mode" to "master",
            "network_carrier" to "", "ac" to "wifi", "tz_name" to "Asia/Shanghai", "resolution" to "",
            "device_platform" to "windows", "device_type" to "Windows", "os_version" to "Windows 11", "fp" to dev,
        )
        val allParams = baseParams + extraParams.associate { it.first to it.second }
        val qs = allParams.entries.joinToString("&") { enc(it.key) + "=" + enc(it.value) }
        var url = "$pcBase$path?$qs"
        val headers = mapOf(
            "User-Agent" to pcAgent,
            "x-luna-background-type" to "foreground",
            "x-luna-is-background-req" to "0",
            "x-luna-is-local-user" to "1",
        )
        val sigBody = JSONObject().put("url", url).put("method", "GET").put("body", "").put("headers", JSONObject(headers)).put("ts_ms", ts).toString()
        val sigResp = Http.raw(signerUrl, "POST", mapOf("Authorization" to "Bearer $signerToken"), sigBody)
        val sig = JSONObject(sigResp)
        if (sig.optBoolean("ok", true) == false) throw RuntimeException("汽水签名被拒绝")
        val flat = HashMap<String, Any>()
        val sh = sig.optJSONObject("headers")
        if (sh != null) for (k in sh.keys()) flat[k] = sh.opt(k)
        for (k in sig.keys()) flat[k] = sig.opt(k)
        val reqHeaders = HashMap(headers)
        for ((k, v) in flat) {
            val lk = k.lowercase()
            if ((lk == "x-helios" || lk == "x-medusa") && v is String) reqHeaders[lk] = v
        }
        val msToken = sig.optString("ms_token", "")
        val aBogus = sig.optString("a_bogus", "")
        if (msToken.isNotBlank()) url += "&msToken=" + enc(msToken)
        if (aBogus.isNotBlank()) url += "&a_bogus=" + enc(aBogus)
        return Http.raw(url, "GET", reqHeaders, null)
    }

    private fun imageUrl(v: Any?): String {
        when (v) {
            is String -> return v
            is org.json.JSONArray -> if (v.length() > 0) return imageUrl(v.opt(0))
            is JSONObject -> {
                val uri = v.optString("uri", "")
                val tpl = v.optString("template_prefix", "")
                if (uri.isNotBlank() && tpl.isNotBlank() && !uri.startsWith("http")) return "https://p3-luna.douyinpic.com/img/${uri}~${tpl}-resize:960:960.png"
                val urls = v.optJSONArray("urls")
                if (urls != null && urls.length() > 0) return urls.optString(0)
                return v.optString("url", "")
            }
        }
        return ""
    }

    private fun mapQTrack(t: JSONObject): Track? {
        val tid = t.optString("id", "").ifBlank { t.optString("id_str", "") }
        if (tid.isBlank()) return null
        val artists = t.optJSONArray("artists")
        val artist = if (artists != null) (0 until artists.length()).map { i ->
            val a = artists.optJSONObject(i)
            a?.optString("name")?.ifBlank { a.optJSONObject("user_info")?.optString("nickname") ?: "" } ?: ""
        }.filter { it.isNotBlank() }.joinToString(" / ") else ""
        val durRaw = t.optLong("duration", t.optLong("duration_ms", 0L))
        val durMs = if (durRaw > 10000L) durRaw else durRaw * 1000L
        val albumObj = t.optJSONObject("album")
        return Track(
            id = tid, platform = id, title = t.optString("name", t.optString("title", "未知歌曲")),
            artist = artist.ifBlank { "未知歌手" }, album = albumObj?.optString("name") ?: "",
            cover = imageUrl(albumObj?.opt("url_cover") ?: t.opt("url_cover")), durationMs = durMs,
        )
    }

    private fun groupTracks(body: JSONObject): List<JSONObject> {
        val groups = body.optJSONArray("result_groups") ?: return emptyList()
        val out = LinkedHashMap<String, JSONObject>()
        val allGroups = mutableListOf<JSONObject>()
        for (i in 0 until groups.length()) groups.optJSONObject(i)?.let { allGroups.add(it) }
        val matched = allGroups.filter { it.optString("id") in listOf("tracks", "track") }
        val ordered = (if (matched.isNotEmpty()) matched else emptyList()) + allGroups
        for (g in ordered) {
            val data = g.optJSONArray("data") ?: continue
            for (i in 0 until data.length()) {
                val row = data.optJSONObject(i) ?: continue
                val entity = row.optJSONObject("entity") ?: row
                val item = entity.optJSONObject("track") ?: entity.optJSONObject("track_wrapper") ?: continue
                val id = item.optString("id", item.optString("id_str", ""))
                if (id.isNotBlank()) out.putIfAbsent(id, item)
            }
        }
        return out.values.toList()
    }

    override suspend fun search(keyword: String, page: Int): List<Track> {
        val cursor = ((page.coerceAtLeast(1) - 1) * 20).toString()
        val body = JSONObject(signedGet("/luna/pc/search/track", listOf(
            "q" to keyword.trim(), "cursor" to cursor, "count" to "20", "search_id" to "", "search_method" to "input", "search_scene" to "",
        )))
        return groupTracks(body).mapNotNull { mapQTrack(it) }.take(20)
    }

    override suspend fun resolveStream(track: Track): Track {
        val body = JSONObject(Http.raw("$appBase/luna/h5/seo_track?track_id=${enc(track.id)}&device_platform=web", "GET", mapOf("User-Agent" to browserUa, "Accept" to "application/json, text/plain, */*")))
        val tp = body.optJSONObject("track_player") ?: body.optJSONObject("seo_track")?.optJSONObject("track_player") ?: JSONObject()
        var vmAny: Any? = tp.opt("video_model")
        for (i in 0 until 3) { if (vmAny is String) { try { vmAny = JSONObject(vmAny as String) } catch (_: Throwable) { vmAny = null } } }
        val vm = vmAny as? JSONObject ?: throw RuntimeException("汽水暂无未加密流")
        val list = vm.optJSONArray("video_list") ?: vm.optJSONArray("videoList") ?: JSONArray()
        val urls = mutableListOf<String>()
        for (i in 0 until list.length()) {
            val v = list.optJSONObject(i) ?: continue
            var meta: Any? = v.opt("video_meta")
            if (meta is String) meta = try { JSONObject(meta as String) } catch (_: Throwable) { null }
            val mObj = meta as? JSONObject
            val encInfo = v.optJSONObject("encrypt_info") ?: v.optJSONObject("EncryptInfo") ?: mObj?.optJSONObject("encrypt_info")
            if (encInfo != null && (encInfo.optString("spade_a").isNotBlank() || encInfo.optString("key_id").isNotBlank() || encInfo.opt("encrypt_type") != null || encInfo.opt("EncryptType") != null)) continue
            // 汽水 SEO 对 VIP 曲常返回 30 秒片段：用 size(Bytes)*8/bitrate(bps) 估算真实时长剔除试听
            val sizeBytes = (mObj?.optLong("size", 0L) ?: 0L).let { if (it > 0L) it else v.optLong("size", 0L) }
            val bitrate = mObj?.optLong("bitrate", 0L) ?: 0L
            if (track.durationMs > 45000L && sizeBytes > 0L && bitrate > 0L) {
                val estMs = sizeBytes * 8000L / bitrate
                if (estMs < (track.durationMs * 0.65).toLong()) continue
            }
            val u = listOf(v.optString("main_url"), v.optString("main_play_url"), v.optString("backup_url"), v.optString("backup_play_url"), v.optString("url"))
                .firstOrNull { it.startsWith("http") } ?: continue
            urls.add(u)
        }
        if (urls.isEmpty()) throw RuntimeException("汽水音乐该曲暂无可直接播放的完整流")
        return track.copy(url = urls.first())
    }

    override suspend fun lyric(track: Track): Pair<String, String> {
        // SEO 接口不带歌词，回退网易云同名同歌手歌词保证歌词可用
        return try {
            val list = NeteaseProvider().search("${track.title} ${track.artist}", 1)
            val hit = list.firstOrNull { it.title.equals(track.title, ignoreCase = true) } ?: list.firstOrNull() ?: return "" to ""
            NeteaseProvider().lyric(hit)
        } catch (_: Throwable) { "" to "" }
    }
}

/** 哔哩哔哩：公开搜索 + DASH 纯音频流（免登录完整曲兜底），与桌面端 bilibili.js 同源 */
class BilibiliProvider : MusicProvider {
    override val id = "bilibili"
    override val label = "哔哩哔哩"

    private val bHeaders = mapOf(
        "Referer" to "https://www.bilibili.com/",
        "Origin" to "https://www.bilibili.com",
        "User-Agent" to "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    )
    @Volatile private var fingerprint: String = ""
    @Volatile private var fingerprintAt: Long = 0L

    private suspend fun cookie(): String {
        if (fingerprint.isNotBlank() && System.currentTimeMillis() - fingerprintAt < 6 * 3600 * 1000L) return fingerprint
        try {
            val j = JSONObject(Http.raw("https://api.bilibili.com/x/frontend/finger/spi", "GET", bHeaders))
            val d = j.optJSONObject("data")
            if (d != null && d.optString("b_3").isNotBlank()) {
                fingerprint = "buvid3=${d.optString("b_3")}; buvid4=${d.optString("b_4")}"
                fingerprintAt = System.currentTimeMillis()
            }
        } catch (_: Throwable) {}
        return fingerprint
    }

    private fun parseDurSec(s: String): Long {
        val parts = s.split(":").map { it.toLongOrNull() ?: 0L }
        return when (parts.size) { 3 -> parts[0] * 3600 + parts[1] * 60 + parts[2]; 2 -> parts[0] * 60 + parts[1]; else -> parts.firstOrNull() ?: 0L }
    }

    override suspend fun search(keyword: String, page: Int): List<Track> {
        val c = cookie()
        val hdr = if (c.isNotBlank()) bHeaders + ("Cookie" to c) else bHeaders
        val url = "https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${Http.enc(keyword)}&page=${page.coerceAtLeast(1)}&page_size=20&order=totalrank"
        val body = JSONObject(Http.raw(url, "GET", hdr))
        val list = body.optJSONObject("data")?.optJSONArray("result") ?: return emptyList()
        return (0 until list.length()).mapNotNull { i ->
            val v = list.optJSONObject(i) ?: return@mapNotNull null
            val bvid = v.optString("bvid")
            if (bvid.isBlank()) return@mapNotNull null
            val title = Http.decodeHtmlEntities(v.optString("title").replace(Regex("<[^>]+>"), "")).trim()
            var pic = v.optString("pic")
            if (pic.startsWith("//")) pic = "https:$pic"
            val durMs = if (v.optString("duration").contains(":")) parseDurSec(v.optString("duration")) * 1000L else v.optLong("duration") * 1000L
            Track(id = bvid, platform = id, title = title, artist = v.optString("author"), album = "哔哩哔哩",
                cover = pic, durationMs = durMs, referer = "https://www.bilibili.com/")
        }
    }

    override suspend fun resolveStream(track: Track): Track {
        val c = cookie()
        val hdr = if (c.isNotBlank()) bHeaders + ("Cookie" to c) else bHeaders
        val view = JSONObject(Http.raw("https://api.bilibili.com/x/web-interface/view?bvid=${Http.enc(track.id)}", "GET", hdr))
        val cid = view.optJSONObject("data")?.optLong("cid", 0L) ?: 0L
        if (cid <= 0L) throw RuntimeException("B站无法获取视频 cid")
        val purl = "https://api.bilibili.com/x/player/playurl?bvid=${Http.enc(track.id)}&cid=$cid&fnval=16&fnver=0&fourk=1&otype=json"
        val j = JSONObject(Http.raw(purl, "GET", hdr))
        val audio = j.optJSONObject("data")?.optJSONObject("dash")?.optJSONArray("audio")
        if (audio != null && audio.length() > 0) {
            val arr = (0 until audio.length()).mapNotNull { audio.optJSONObject(it) }.sortedByDescending { it.optLong("bandwidth", 0L) }
            // 优先 192k(id=30280) 或 132k(id=30232)，都没有取最高带宽 AAC
            val pick = arr.firstOrNull { it.optLong("id") == 30280L } ?: arr.firstOrNull { it.optLong("id") == 30232L } ?: arr.first()
            val u = pick.optString("baseUrl").ifBlank { pick.optString("base_url") }
            if (u.startsWith("http")) return track.copy(url = u, referer = "https://www.bilibili.com/")
        }
        val durl = j.optJSONObject("data")?.optJSONArray("durl")?.optJSONObject(0)?.optString("url")
        if (!durl.isNullOrBlank()) return track.copy(url = durl, referer = "https://www.bilibili.com/")
        throw RuntimeException("B站暂无可用音频流")
    }

    override suspend fun lyric(track: Track): Pair<String, String> {
        return try {
            val list = NeteaseProvider().search("${track.title} ${track.artist}", 1)
            val hit = list.firstOrNull() ?: return "" to ""
            NeteaseProvider().lyric(hit)
        } catch (_: Throwable) { "" to "" }
    }
}

class ProviderHub {
    val netease = NeteaseProvider()
    val qq = QqProvider()
    val kugou = KugouProvider()
    val qishui = QishuiProvider()
    val bilibili = BilibiliProvider()
    val all: List<MusicProvider> = listOf(netease, qq, kugou, qishui)
    val byId: Map<String, MusicProvider> = (all + bilibili).associateBy { it.id }

    suspend fun search(keyword: String, platform: String = "netease", page: Int = 1): List<Track> {
        if (platform == "all") return coroutineScope {
            val deferred = all.map { p -> async { try { p.search(keyword, page) } catch (_: Throwable) { emptyList() } } }
            deferred.flatMap { it.await() }.distinctBy { it.title + "|" + it.artist }.take(60)
        }
        val p = byId[platform] ?: netease
        return p.search(keyword, page)
    }

    /** 解析播放链接 + 歌词；失败或试听片段自动跨平台换源（同歌名+歌手匹配，保留原曲展示信息与原平台歌词） */
    suspend fun prepareForPlay(track: Track, preferOthers: Boolean = false, skipUrls: Set<String> = emptySet()): Pair<Track, List<LyricLine>> = coroutineScope {
        val lyricDeferred = async { try { byId[track.platform]?.lyric(track) ?: ("" to "") } catch (_: Throwable) { "" to "" } }

        fun isFullStream(r: Track, refDurationMs: Long): Boolean {
            val u = r.url.trim()
            if (!u.startsWith("https://") && !u.startsWith("http://")) return false
            if (u.length < 24 || u in skipUrls) return false
            return true
        }

        var resolved: Track? = null

        // 第一轮：优先只解析本平台（preferOthers 时跳过本平台）
        val primaryProviders = if (preferOthers) emptyList() else listOfNotNull(byId[track.platform])
        for (p in primaryProviders) {
            try {
                val r = p.resolveStream(track)
                if (isFullStream(r, track.durationMs)) { resolved = track.copy(url = r.url, cover = if (track.cover.isNotBlank()) track.cover else r.cover); break }
            } catch (_: Throwable) {}
        }

        // 第二轮：与电脑端 stream:fallback 同策略——跨平台搜候选，用同源置信度评分器择优（≥78 分剔除翻唱/Live/DJ/钢琴版）
        if (resolved == null) {
            val crossList = listOf(qishui, kugou, qq, bilibili).filter { p -> p.id != track.platform }
            val kw = (track.title + " " + track.artist).replace(Regex("\\s+"), " ").trim()
            val rawResults: List<List<Track>> = withTimeoutOrNull(11000L) {
                crossList.map { p ->
                    async { try { withTimeoutOrNull(7000L) { p.search(kw, 1) } ?: emptyList() } catch (_: Throwable) { emptyList() } }
                }.awaitAll()
            } ?: crossList.map { emptyList() }

            val scored = mutableListOf<Triple<Track, Double, String>>() // candidate track, score, scoreTitle
            crossList.forEachIndexed { pi, prov ->
                for (alt in rawResults.getOrElse(pi) { emptyList() }) {
                    val scoreTitle = if (prov.id == "bilibili") {
                        val mBook = Regex("《([^》]{1,40})》").find(alt.title)
                        val mCorner = Regex("「([^」]{1,40})」").find(alt.title)
                        when { mBook != null -> mBook.groupValues[1].trim(); mCorner != null -> mCorner.groupValues[1].trim(); else -> alt.title }
                    } else alt.title
                    val s = TrackMatch.score(
                        scoreTitle, alt.artist, alt.durationMs, alt.album,
                        track.title, track.artist, track.durationMs, track.album,
                        candidateArtistBonusArtist = track.artist, artistSearchText = alt.title + " " + alt.artist,
                    )
                    if (s >= 78.0) scored.add(Triple(alt, s, scoreTitle))
                }
            }
            val platPriority = mapOf("qishui" to 0, "kugou" to 1, "qq" to 2, "bilibili" to 3)
            val perProviderCount = HashMap<String, Int>()
            val altTracks = scored.sortedWith(compareByDescending<Triple<Track, Double, String>> { it.second }.thenBy { platPriority[it.first.platform] ?: 9 })
                .filter { item ->
                    val n = perProviderCount[item.first.platform] ?: 0
                    if (n >= 3) false else { perProviderCount[item.first.platform] = n + 1; true }
                }
                .take(6).map { it.first }

            for (alt in altTracks) {
                try {
                    val r = byId[alt.platform]!!.resolveStream(alt)
                    if (isFullStream(r, track.durationMs) && r.url !in skipUrls) {
                        resolved = track.copy(url = r.url, cover = if (track.cover.isNotBlank()) track.cover else r.cover, referer = r.referer)
                        break
                    }
                } catch (_: Throwable) {}
            }
        }
        val finalTrack = resolved ?: throw RuntimeException("未找到可播放的音源，请尝试换一首或切换平台")
        val pair = lyricDeferred.await()
        val lrc = if (finalTrack.lyric.isNotBlank()) finalTrack.lyric else pair.first
        val tly = if (finalTrack.tlyric.isNotBlank()) finalTrack.tlyric else pair.second
        finalTrack.copy(lyric = lrc, tlyric = tly) to LyricClock.parse(lrc, tly)
    }
}
