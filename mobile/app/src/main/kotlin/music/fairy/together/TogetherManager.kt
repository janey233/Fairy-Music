package music.fairy.together

import android.content.Context
import android.net.wifi.WifiManager
import android.os.PowerManager
import android.util.Base64
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import music.fairy.domain.*
import music.fairy.providers.ProviderHub
import music.fairy.transport.MqttMesh
import music.fairy.transport.RoomCrypto
import org.json.JSONObject
import java.net.URLDecoder

class TogetherManager(
    private val appContext: Context,
    private val scope: CoroutineScope,
    private val providers: ProviderHub,
) {
    private val mesh by lazy { MqttMesh(appContext, scope) }
    private val selfId = "m" + RoomCrypto.randomHex(6)

    private val _roomState = MutableStateFlow(TogetherRoomState())
    val roomState: StateFlow<TogetherRoomState> = _roomState

    private val _roomLyrics = MutableStateFlow<List<LyricLine>>(emptyList())
    val roomLyrics: StateFlow<List<LyricLine>> = _roomLyrics

    private val _roomLyricIndex = MutableStateFlow(-1)
    val roomLyricIndex: StateFlow<Int> = _roomLyricIndex

    private val _audioEnabled = MutableStateFlow(true)
    val audioEnabled: StateFlow<Boolean> = _audioEnabled

    private val _brokerCount = MutableStateFlow(0)
    val brokerCount: StateFlow<Int> = _brokerCount

    var selfName: String = "手机听众"
    var joinPassword: String = ""

    private var client: WebRtcGuestClient? = null
    private var roomKey: String = ""
    private var roomCode: String = ""
    private var passHash: String = ""
    private val pendingQueueAdds = ArrayDeque<Track>()
    private var currentRoomKey: String = ""
    private var lastSongLyricKey: String = ""

    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    init {
        scope.launch(Dispatchers.Default) {
            while (isActive) {
                delay(2000)
                _brokerCount.value = mesh.readyBrokerCount()
                val s = _roomState.value
                if (s.connected || s.song != null) {
                    val pos = s.estimatedPositionMs(System.currentTimeMillis())
                    _roomLyricIndex.value = LyricClock.indexAt(_roomLyrics.value, pos)
                }
            }
        }
    }

    data class ParsedInvite(val room: String, val key: String)

    fun parseInvite(input: String): ParsedInvite {
        val text = input.trim()
        if (text.isEmpty()) return ParsedInvite("", "")
        val urlMatch = Regex("""fairymusic://[^\s"'<>]+""", RegexOption.IGNORE_CASE).find(text)
        if (urlMatch != null) {
            val u = urlMatch.value
            val roomM = Regex("[?&]room=([A-Za-z0-9]{6})\\b").find(u)
            val kM = Regex("[?&]k=([A-Za-z0-9_-]{8,160})").find(u)
            if (roomM != null) return ParsedInvite(roomM.groupValues[1].uppercase(), kM?.groupValues?.get(1) ?: "")
        }
        val kGlobal = Regex("[?&]k=([A-Za-z0-9_-]{8,160})").find(text)?.groupValues?.get(1) ?: ""
        val clean = text.uppercase()
        if (Regex("[A-Z0-9]{6}").matches(clean)) return ParsedInvite(clean, kGlobal)
        val qRoom = Regex("[?&]room=([A-Za-z0-9]{6})\\b", RegexOption.IGNORE_CASE).find(text)
        if (qRoom != null) return ParsedInvite(qRoom.groupValues[1].uppercase(), kGlobal)
        val cnRoom = Regex("""房间码[:：\s]+([A-Za-z0-9]{6})""").find(text)
        if (cnRoom != null) return ParsedInvite(cnRoom.groupValues[1].uppercase(), kGlobal)
        val matches = Regex("[A-Z0-9]{6}").findAll(text.uppercase()).map { it.value }.filter { it.any { c -> c.isDigit() } || it.length == 6 }.distinct().toList()
        val pureTokens = text.split(Regex("\\s+")).filter { Regex("[A-Za-z0-9]{6}").matches(it) }
        val room = when {
            pureTokens.size == 1 -> pureTokens[0].uppercase()
            matches.size == 1 -> matches[0]
            else -> ""
        }
        return ParsedInvite(room, kGlobal)
    }

    fun join(rawInput: String, password: String, name: String) {
        val inv = parseInvite(rawInput)
        if (inv.room.length != 6) {
            _roomState.value = _roomState.value.copy(status = "请输入 6 位房间码，或粘贴包含房间号的邀请链接")
            return
        }
        if (name.isNotBlank()) selfName = name.trim()
        joinPassword = password.trim()
        leaveInternal(false)
        roomCode = inv.room
        roomKey = inv.key
        currentRoomKey = inv.key
        passHash = RoomCrypto.hashRoomPassword(roomCode, joinPassword)
        acquireLocks()
        val sig = "G" + (0 until 8).map { "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".random() }.joinToString("")
        _roomState.value = TogetherRoomState(roomCode = roomCode, status = "正在连接房主…")
        startClient(sig)
    }

    private fun startClient(sig: String) {
        val c = WebRtcGuestClient(
            appContext = appContext,
            scope = scope,
            mesh = mesh,
            roomCode = roomCode,
            roomKey = roomKey,
            sig = sig,
            passHash = passHash,
            selfName = selfName,
            selfId = selfId,
            listener = object : WebRtcGuestClient.Listener {
                override fun onRoomMessage(msg: JSONObject) {
                    handleRoomData(msg)
                }
                override fun onLinkStatus(status: String, connected: Boolean) {
                    val cur = _roomState.value
                    _roomState.value = cur.copy(status = if (cur.connected) "" else status, connected = cur.connected)
                }
                override fun onTerminalLeave(reason: String) {
                    _roomState.value = _roomState.value.copy(connected = false, status = reason)
                    client?.leave()
                    client = null
                    releaseLocks()
                }
            }
        )
        client = c
        c.start()
    }

    private fun handleRoomData(msg: JSONObject) {
        val now = System.currentTimeMillis()
        val res = RoomReducer.reduce(_roomState.value, msg, now)
        _roomState.value = res.state
        val song = res.state.song
        if (song != null) {
            val k = song.key
            if (k != lastSongLyricKey) {
                lastSongLyricKey = k
                _roomLyrics.value = emptyList()
                _roomLyricIndex.value = -1
                scope.launch(Dispatchers.IO) {
                    val lines = fetchLyricsForSong(song)
                    if (_roomState.value.song?.key == song.key) _roomLyrics.value = lines
                }
            }
        }
        // 重连进房后补发断线期插歌（对齐桌面 tgFlushOfflineNext）
        if (msg.optString("t") == "welcome" && pendingQueueAdds.isNotEmpty()) {
            val items = pendingQueueAdds.toList()
            pendingQueueAdds.clear()
            scope.launch {
                items.forEachIndexed { i, t ->
                    delay(200L + i * 160L)
                    val ok = client?.sendData(RoomReducer.queueAdd(t, next = true, pos = i)) ?: false
                    if (!ok) pendingQueueAdds.add(t)
                }
            }
        }
    }

    private suspend fun fetchLyricsForSong(song: Track): List<LyricLine> {
        val p = providers.byId[song.platform]
        val direct = try { p?.lyric(song) } catch (_: Throwable) { null }
        if (direct != null && direct.first.isNotBlank()) return LyricClock.parse(direct.first, direct.second)
        // 跨平台找同名歌词兜底
        for (other in providers.all.filter { it.id != song.platform }) {
            try {
                val cand = other.search(song.title + " " + song.artist, 1).firstOrNull { it.title.contains(song.title.take(4)) || song.title.contains(it.title.take(4)) }
                if (cand != null) {
                    val pair = other.lyric(cand)
                    if (pair.first.isNotBlank()) return LyricClock.parse(pair.first, pair.second)
                }
            } catch (_: Throwable) {}
        }
        return emptyList()
    }

    fun updatePasswordAndRetry(newPassword: String) {
        joinPassword = newPassword.trim()
        passHash = RoomCrypto.hashRoomPassword(roomCode, joinPassword)
        client?.let { it.leave() }
        val sig = "G" + (0 until 8).map { "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".random() }.joinToString("")
        _roomState.value = _roomState.value.copy(status = "正在使用新密码重新加入…")
        acquireLocks()
        startClient(sig)
    }

    /** 把歌插到房主下一首：连接正常时立即发送；短暂断线自动暂存并在恢复后补发 */
    fun addSongNext(track: Track): Boolean {
        if (roomCode.isEmpty()) {
            _roomState.value = _roomState.value.copy(status = "请先加入一起听房间")
            return false
        }
        val ok = client?.sendData(RoomReducer.queueAdd(track, next = true, pos = 0)) ?: false
        if (ok) {
            _roomState.value = _roomState.value.copy(status = "已排到房主下一首：" + track.title)
        } else {
            pendingQueueAdds.add(track)
            _roomState.value = _roomState.value.copy(status = "连接短暂波动，已暂存插歌并在恢复后补发：" + track.title)
        }
        return true
    }

    fun sendCmd(cmd: String, value: Any? = null): Boolean {
        if (!_roomState.value.allowMemberControl && (cmd == "play" || cmd == "pause" || cmd == "next" || cmd == "prev")) {
            _roomState.value = _roomState.value.copy(status = "房主设置了仅房主可控制播放")
            return false
        }
        return client?.sendData(RoomReducer.guestCommand(cmd, value)) ?: false
    }

    fun sendSeek(seconds: Double): Boolean = sendCmd("seek", seconds)

    fun sendChat(text: String): Boolean {
        if (text.isBlank()) return false
        val clean = text.trim().take(200)
        return client?.sendData(RoomReducer.chatSend(clean)) ?: false
    }

    fun toggleAudio() {
        val next = !_audioEnabled.value
        _audioEnabled.value = next
        client?.setAudioEnabled(next)
    }

    fun leave() = leaveInternal(true)

    private fun leaveInternal(clearStatus: Boolean) {
        try { client?.leave() } catch (_: Throwable) {}
        client = null
        releaseLocks()
        pendingQueueAdds.clear()
        lastSongLyricKey = ""
        _roomLyrics.value = emptyList()
        _roomLyricIndex.value = -1
        _roomState.value = if (clearStatus) TogetherRoomState(status = "") else _roomState.value.copy(connected = false, status = "")
    }

    private fun acquireLocks() {
        try {
            val pm = appContext.getSystemService(Context.POWER_SERVICE) as PowerManager
            if (wakeLock == null) wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "fairy:together").apply { acquire(4 * 60 * 60 * 1000L) }
            val wm = appContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            if (wifiLock == null) wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_LOW_LATENCY, "fairy:wifi").apply { acquire() }
        } catch (_: Throwable) {}
    }

    private fun releaseLocks() {
        try { if (wakeLock?.isHeld == true) wakeLock?.release() } catch (_: Throwable) {}
        wakeLock = null
        try { if (wifiLock?.isHeld == true) wifiLock?.release() } catch (_: Throwable) {}
        wifiLock = null
    }
}
