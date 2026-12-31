package music.fairy.player

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.IBinder
import android.widget.Toast
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import music.fairy.db.*
import music.fairy.domain.*
import music.fairy.providers.ProviderHub

class PlayerManager(
    private val appContext: Context,
    private val scope: CoroutineScope,
    private val providers: ProviderHub,
) {
    private val db by lazy { FairyDatabase.get(appContext) }
    private val dao by lazy { db.dao() }

    private val _queue = MutableStateFlow(PlayQueue())
    val queue: StateFlow<PlayQueue> = _queue

    private val _isPlaying = MutableStateFlow(false)
    val isPlaying: StateFlow<Boolean> = _isPlaying

    private val _positionMs = MutableStateFlow(0L)
    val positionMs: StateFlow<Long> = _positionMs

    private val _durationMs = MutableStateFlow(0L)
    val durationMs: StateFlow<Long> = _durationMs

    private val _speed = MutableStateFlow(1.0f)
    val speed: StateFlow<Float> = _speed

    private val _lyrics = MutableStateFlow<List<LyricLine>>(emptyList())
    val lyrics: StateFlow<List<LyricLine>> = _lyrics

    private val _lyricIndex = MutableStateFlow(-1)
    val lyricIndex: StateFlow<Int> = _lyricIndex

    private val _lyricOffsetMs = MutableStateFlow(0L)
    val lyricOffsetMs: StateFlow<Long> = _lyricOffsetMs

    private val _timerLabel = MutableStateFlow("")
    val timerLabel: StateFlow<String> = _timerLabel

    private val _toast = kotlinx.coroutines.flow.MutableSharedFlow<String>(extraBufferCapacity = 16)
    val toast: kotlinx.coroutines.flow.SharedFlow<String> = _toast

    private val _loading = MutableStateFlow(false)
    val loading: StateFlow<Boolean> = _loading

    val favorites: StateFlow<List<Track>> = dao.observeByKind("favorite").map { list -> list.map { it.toDomain() } }
        .stateIn(scope, SharingStarted.WhileSubscribed(5000), emptyList())

    val history: StateFlow<List<Track>> = dao.observeByKind("history").map { list -> list.map { it.toDomain() } }
        .stateIn(scope, SharingStarted.WhileSubscribed(5000), emptyList())

    private val _playlists = MutableStateFlow<Map<String, List<Track>>>(emptyMap())
    val playlists: StateFlow<Map<String, List<Track>>> = _playlists

    private var player: ExoPlayer? = null
    private var service: PlaybackService? = null

    private val conn = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName, binder: IBinder) {
            val svc = (binder as? PlaybackService.LocalBinder)?.service ?: return
            service = svc
            attachPlayer(svc.exoPlayer)
        }
        override fun onServiceDisconnected(name: ComponentName) {
            player = null
            service = null
        }
    }

    private var playGen = 0
    private val urlCache = HashMap<String, Pair<Track, Long>>()
    private var previewSwitchedForKey: String? = null
    private val lyricCache = HashMap<String, Pair<String, String>>()
    private val retriedKeys = HashSet<String>()
    private val blockedUrls = HashSet<String>()
    private var timerMode: String = "OFF" // OFF, COUNTDOWN, AFTER_SONG, AFTER_QUEUE
    private var timerEndAt = 0L

    init {
        val intent = Intent(appContext, PlaybackService::class.java).setAction(PlaybackService.ACTION_LOCAL_BIND)
        try { appContext.bindService(intent, conn, Context.BIND_AUTO_CREATE) } catch (_: Throwable) {}
        scope.launch(Dispatchers.Main.immediate) {
            while (isActive) {
                val p = player
                if (p != null) {
                    val pos = runCatching { p.currentPosition }.getOrDefault(0L).coerceAtLeast(0L)
                    val dur = runCatching { p.duration }.getOrDefault(0L).let { if (it > 0 && it != C_TIME_UNSET) it else (_queue.value.current?.durationMs ?: 0L) }
                    _positionMs.value = pos
                    _durationMs.value = dur
                    _lyricIndex.value = LyricClock.indexAt(_lyrics.value, pos + _lyricOffsetMs.value)
                }
                updateTimer()
                delay(250)
            }
        }
        scope.launch {
            dao.observePlaylistNames().collect { names ->
                val map = HashMap<String, List<Track>>()
                for (n in names) map[n] = dao.listByKindOnce("playlist", n).map { it.toDomain() }
                _playlists.value = map
            }
        }
    }

    companion object {
        const val C_TIME_UNSET = Long.MIN_VALUE
    }

    private fun attachPlayer(p: ExoPlayer) {
        player = p
        p.setPlaybackSpeed(_speed.value)
        p.addListener(object : Player.Listener {
            override fun onIsPlayingChanged(playing: Boolean) {
                _isPlaying.value = playing
            }
            override fun onPlaybackStateChanged(state: Int) {
                if (state == Player.STATE_ENDED) {
                    _positionMs.value = runCatching { p.duration }.getOrDefault(0L).let { if (it > 0) it else _positionMs.value }
                    handleEnded()
                } else if (state == Player.STATE_READY) {
                    // 兜底：若直链实际是约 30 秒试听而 API 未标记，自动跨源换完整源（仅尝试一次防循环）
                    val cur = _queue.value.current ?: return
                    val expDur = cur.durationMs
                    val realDur = p.duration
                    if (expDur > 45000L && realDur > 0L && realDur < (expDur * 0.65).toLong() && previewSwitchedForKey != cur.key) {
                        previewSwitchedForKey = cur.key
                        synchronized(urlCache) { urlCache.remove(cur.key) }
                        toast("当前平台仅提供试听，正在切换其他平台完整音源…")
                        scope.launch { playTrackInternal(cur, _queue.value.index, retry = false, forceCrossSource = true) }
                    }
                }
            }
            override fun onPlayerError(error: PlaybackException) {
                val cur = _queue.value.current ?: return
                val failedUrl = p.currentMediaItem?.localConfiguration?.uri?.toString()
                if (!failedUrl.isNullOrBlank()) synchronized(blockedUrls) { blockedUrls.add(failedUrl) }
                // 播放链失效：清缓存并跳过坏链接跨源重解析一次，仍失败自动下一首
                synchronized(urlCache) { urlCache.remove(cur.key) }
                if (retriedKeys.add(cur.key)) {
                    toast("当前链接失效，正在自动换源重试…")
                    scope.launch { playTrackInternal(cur, _queue.value.index, retry = true, forceCrossSource = true) }
                } else {
                    toast("音源受限，自动切换下一首")
                    playNext(true)
                }
            }
        })
        // 服务绑定前已有播放状态同步一次
        _isPlaying.value = p.isPlaying
    }

    fun toast(msg: String) {
        _toast.tryEmit(msg)
    }

    private fun currentPos(): Long = runCatching { player?.currentPosition ?: _positionMs.value }.getOrDefault(_positionMs.value)

    fun playTrack(track: Track, contextList: List<Track> = emptyList()) {
        val list = if (contextList.isNotEmpty()) contextList else listOf(track)
        val idx = list.indexOfFirst { it.key == track.key }.let { if (it >= 0) it else 0 }
        _queue.value = _queue.value.replaceAll(list, idx)
        retriedKeys.remove(track.key)
        synchronized(blockedUrls) { blockedUrls.clear() }
        scope.launch { playTrackInternal(track, idx, retry = false) }
    }

    fun playAt(index: Int) {
        val q = _queue.value
        if (index !in q.tracks.indices) return
        _queue.value = q.jumpTo(index)
        scope.launch { playTrackInternal(q.tracks[index], index, retry = false) }
    }

    private suspend fun playTrackInternal(track: Track, expectedIndex: Int, retry: Boolean, forceCrossSource: Boolean = false) {
        if (!forceCrossSource) previewSwitchedForKey = null
        val myGen = ++playGen
        _loading.value = true
        try {
            val (resolved, lines) = withContext(Dispatchers.IO) {
                val cached: Track? = if (forceCrossSource) null else synchronized(urlCache) {
                    val e = urlCache[track.key]
                    if (e != null && System.currentTimeMillis() - e.second < 25 * 60 * 1000L) e.first else null
                }
                val skips: Set<String> = synchronized(blockedUrls) { blockedUrls.toSet() }
                val r: Track = cached ?: providers.prepareForPlay(track, preferOthers = forceCrossSource, skipUrls = skips).first
                if (cached == null) {
                    synchronized(urlCache) { urlCache[track.key] = r to System.currentTimeMillis() }
                }
                val lyricPair: Pair<String, String>? = if (r.lyric.isNotBlank()) Pair(r.lyric, r.tlyric) else lyricCache[track.key]
                if (lyricPair != null) synchronized(lyricCache) { lyricCache[track.key] = lyricPair }
                val finalR: Track = r.copy(lyric = lyricPair?.first ?: r.lyric, tlyric = lyricPair?.second ?: r.tlyric)
                Pair(finalR, LyricClock.parse(finalR.lyric, finalR.tlyric))
            }
            if (myGen != playGen) return
            _lyrics.value = lines
            _lyricIndex.value = LyricClock.indexAt(lines, currentPos() + _lyricOffsetMs.value)
            val p = player
            if (p == null) {
                toast("播放器服务正在启动，请稍候重试")
                _loading.value = false
                return
            }
            val ref = resolved.referer.ifBlank {
                when (resolved.platform) { "kugou" -> "https://www.kugou.com/"; "netease" -> "https://music.163.com/"; else -> "https://music.163.com/" }
            }
            PlaybackService.dsFactory?.setDefaultRequestProperties(mapOf(
                "Referer" to ref,
                "User-Agent" to "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            ))
            p.setMediaItem(PlaybackService.simpleMediaItem(resolved, resolved.url))
            p.setPlaybackSpeed(_speed.value)
            p.prepare()
            p.playWhenReady = true
            _isPlaying.value = true
            _positionMs.value = 0L
            _durationMs.value = resolved.durationMs
            // 记录历史与缓存歌词/地址到 Room
            scope.launch(Dispatchers.IO) {
                try {
                    dao.upsertTrack(resolved.toStored())
                    val maxPos = dao.maxPosition("history", "") ?: 0
                    dao.upsertBookmark(Bookmark("history", "", resolved.key, maxPos + 1, System.currentTimeMillis()))
                } catch (_: Throwable) {}
            }
            // 预取下一首播放链接，缩短切歌时间
            scope.launch(Dispatchers.IO) {
                val nIdx = _queue.value.nextIndex(auto = true)
                val nt = _queue.value.tracks.getOrNull(nIdx)
                if (nt != null && nt.key != track.key) {
                    val has = synchronized(urlCache) { urlCache.containsKey(nt.key) }
                    if (!has) {
                        try {
                            val r = providers.prepareForPlay(nt).first
                            synchronized(urlCache) { urlCache[nt.key] = r to System.currentTimeMillis() }
                        } catch (_: Throwable) {}
                    }
                }
            }
        } catch (e: Throwable) {
            if (myGen == playGen) {
                _isPlaying.value = false
                toast(e.message ?: "播放失败，请换一首试试")
            }
        } finally {
            if (myGen == playGen) _loading.value = false
        }
    }

    private fun handleEnded() {
        when (timerMode) {
            "AFTER_SONG" -> {
                cancelTimer()
                player?.pause()
                player?.seekTo(0)
                _isPlaying.value = false
                toast("已按定时设置：播完此歌后暂停")
                return
            }
            "AFTER_QUEUE" -> {
                val q = _queue.value
                if (q.index >= q.tracks.lastIndex) {
                    cancelTimer()
                    player?.pause()
                    _isPlaying.value = false
                    toast("已按定时设置：播完歌单后暂停")
                    return
                }
            }
        }
        playNext(true)
    }

    fun togglePlay() {
        val p = player
        if (p == null) { toast("播放器尚未就绪"); return }
        if (p.isPlaying) p.pause()
        else {
            if (p.currentMediaItem == null && _queue.value.current != null) {
                scope.launch { playTrackInternal(_queue.value.current!!, _queue.value.index, false) }
            } else p.play()
        }
    }

    fun pause() { player?.pause(); _isPlaying.value = false }

    fun playNext(auto: Boolean = false) {
        val q = _queue.value
        if (q.tracks.isEmpty()) return
        val nextIdx = q.nextIndex(auto, shuffleSeed = (System.currentTimeMillis() % Int.MAX_VALUE).toInt())
        if (nextIdx < 0) {
            player?.pause()
            _isPlaying.value = false
            return
        }
        _queue.value = q.copy(index = nextIdx)
        scope.launch { playTrackInternal(q.tracks[nextIdx], nextIdx, false) }
    }

    fun playPrev() {
        if (currentPos() > 3000) {
            player?.seekTo(0); return
        }
        val q = _queue.value
        if (q.tracks.isEmpty()) return
        val idx = q.prevIndex().coerceAtLeast(0)
        _queue.value = q.copy(index = idx)
        scope.launch { playTrackInternal(q.tracks[idx], idx, false) }
    }

    fun seekTo(ms: Long) {
        val p = player ?: return
        val dur = _durationMs.value
        val target = if (dur > 0) ms.coerceIn(0, dur) else ms.coerceAtLeast(0)
        p.seekTo(target)
        _positionMs.value = target
        _lyricIndex.value = LyricClock.indexAt(_lyrics.value, target + _lyricOffsetMs.value)
    }

    fun cycleMode() {
        val next = when (_queue.value.mode) {
            PlayMode.SEQUENCE -> PlayMode.LOOP
            PlayMode.LOOP -> PlayMode.SINGLE
            PlayMode.SINGLE -> PlayMode.SHUFFLE
            PlayMode.SHUFFLE -> PlayMode.SEQUENCE
        }
        _queue.value = _queue.value.copy(mode = next)
        toast("播放模式：" + when (next) { PlayMode.SEQUENCE -> "顺序播放"; PlayMode.LOOP -> "列表循环"; PlayMode.SINGLE -> "单曲循环"; PlayMode.SHUFFLE -> "随机播放" })
    }

    /** 随时插到本机队列下一首：在播放他人歌单、随机或单曲循环时均生效且去重 */
    fun insertNext(track: Track): Boolean {
        val before = _queue.value
        if (before.tracks.isEmpty() || before.index < 0) {
            playTrack(track, listOf(track))
            toast("已开始播放：" + track.title)
            return true
        }
        _queue.value = before.insertNext(track)
        toast("已插到本机下一首：" + track.title)
        return true
    }

    fun removeAt(i: Int) { _queue.value = _queue.value.removeAt(i) }

    fun clearQueue() {
        val cur = _queue.value.current
        _queue.value = if (cur != null) PlayQueue(listOf(cur), 0, _queue.value.mode) else PlayQueue()
        toast("已清空剩余播放列表")
    }

    fun setSpeed(speed: Float) {
        val v = speed.coerceIn(0.5f, 3.0f)
        _speed.value = v
        player?.setPlaybackSpeed(v)
    }

    fun adjustLyricOffset(deltaMs: Long) {
        _lyricOffsetMs.value = (_lyricOffsetMs.value + deltaMs).coerceIn(-10000L, 10000L)
    }

    fun startCountdownTimer(minutes: Int) {
        val mins = minutes.coerceIn(1, 720)
        timerMode = "COUNTDOWN"
        timerEndAt = System.currentTimeMillis() + mins * 60 * 1000L
        updateTimer()
        toast("定时关闭已开启：$mins 分钟后暂停播放")
    }

    fun setTimerAfterSong() {
        timerMode = "AFTER_SONG"
        _timerLabel.value = "播完本首"
        toast("将在播完当前歌曲后暂停")
    }

    fun setTimerAfterQueue() {
        timerMode = "AFTER_QUEUE"
        _timerLabel.value = "播完歌单"
        toast("将在播完当前歌单后暂停")
    }

    fun cancelTimer() {
        timerMode = "OFF"
        _timerLabel.value = ""
    }

    private fun updateTimer() {
        if (timerMode == "COUNTDOWN") {
            val left = timerEndAt - System.currentTimeMillis()
            if (left <= 0) {
                cancelTimer()
                player?.pause()
                _isPlaying.value = false
                toast("定时时间到，已暂停播放")
                return
            }
            val totalSec = (left + 999) / 1000
            _timerLabel.value = "%02d:%02d".format(totalSec / 60, totalSec % 60)
        }
    }

    suspend fun toggleFavorite(track: Track): Boolean {
        return withContext(Dispatchers.IO) {
            try {
                dao.upsertTrack(track.toStored())
                val exist = dao.findBookmark("favorite", track.key)
                if (exist != null) {
                    dao.deleteBookmark("favorite", track.key)
                    withContext(Dispatchers.Main) { toast("已取消收藏") }
                    false
                } else {
                    val maxPos = dao.maxPosition("favorite", "") ?: 0
                    dao.upsertBookmark(Bookmark("favorite", "", track.key, maxPos + 1, System.currentTimeMillis()))
                    withContext(Dispatchers.Main) { toast("已收藏到「我喜欢」") }
                    true
                }
            } catch (_: Throwable) { false }
        }
    }

    fun savePlaylist(name: String, tracks: List<Track>) {
        val n = name.trim()
        if (n.isEmpty()) return
        scope.launch(Dispatchers.IO) {
            try {
                for ((i, t) in tracks.withIndex()) {
                    dao.upsertTrack(t.toStored())
                    dao.upsertBookmark(Bookmark("playlist", n, t.key, i, System.currentTimeMillis()))
                }
            } catch (_: Throwable) {}
        }
    }

    fun addToPlaylist(name: String, track: Track) {
        val n = name.trim()
        if (n.isEmpty()) return
        scope.launch(Dispatchers.IO) {
            try {
                dao.upsertTrack(track.toStored())
                val maxPos = dao.maxPosition("playlist", n) ?: 0
                dao.upsertBookmark(Bookmark("playlist", n, track.key, maxPos + 1, System.currentTimeMillis()))
            } catch (_: Throwable) {}
        }
        toast("已加入歌单「$n」")
    }

    fun removeFromPlaylist(name: String, track: Track) {
        scope.launch(Dispatchers.IO) { try { dao.removeFromPlaylist(name, track.key) } catch (_: Throwable) {} }
    }
}
