package music.fairy.together

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import kotlinx.coroutines.*
import music.fairy.domain.Backoff
import music.fairy.transport.MqttMesh
import music.fairy.transport.RoomCrypto
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.*
import org.webrtc.audio.JavaAudioDeviceModule
import java.nio.ByteBuffer
import java.util.Collections
import java.util.concurrent.atomic.AtomicInteger

class WebRtcGuestClient(
    private val appContext: Context,
    private val scope: CoroutineScope,
    private val mesh: MqttMesh,
    private val roomCode: String,
    private val roomKey: String,
    private val sig: String,
    private val passHash: String,
    private val selfName: String,
    private val selfId: String,
    private val listener: Listener,
) {
    interface Listener {
        fun onRoomMessage(msg: JSONObject)
        fun onLinkStatus(status: String, connected: Boolean)
        fun onTerminalLeave(reason: String)
    }

    private val iceServers = Collections.synchronizedList(mutableListOf<PeerConnection.IceServer>())
    private val defaultStun = listOf(
        "stun:stun.chat.bilibili.com:3478",
        "stun:stun.cloudflare.com:3478",
        "stun:stun.l.google.com:19302",
    )

    private var pcFactory: PeerConnectionFactory? = null
    private var adm: JavaAudioDeviceModule? = null

    @Volatile private var closed = false
    @Volatile private var welcomed = false
    @Volatile private var answerGot = false
    @Volatile private var recovering = false
    @Volatile private var dcRecovering = false
    @Volatile private var generation = 0
    @Volatile private var remoteAudioEnabled = true

    private val attemptCounter = AtomicInteger(0)

    private class Session(val gen: Int, val pc: PeerConnection, @Volatile var dc: DataChannel, var isRecovery: Boolean = false) {
        @Volatile var dcOpen = false
        @Volatile var remoteSet = false
        @Volatile var offerSdp = ""
        val remoteIceQueue = ArrayList<JSONObject>()
        val sentCands = ArrayList<JSONObject>()
        val seenIce = HashSet<String>()
        var offerJob: Job? = null
        var helloJob: Job? = null
        var pingJob: Job? = null
        var discJob: Job? = null
        var restartJob: Job? = null
        var restartResendJob: Job? = null
        var answerTimerJob: Job? = null
        var dcRecoverTimerJob: Job? = null
    }

    @Volatile private var active: Session? = null
    private val retiredPcs = ArrayList<PeerConnection>()

    private val roomTopic: String
        get() = if (roomKey.isNotBlank()) RoomCrypto.secureTopic(roomCode, roomKey) else RoomCrypto.legacyTopic(roomCode)

    private var roomBus: MqttMesh.RoomBus? = null

    fun start() {
        buildFactory()
        roomBus = mesh.subscribeRoom(roomCode, roomKey) { msg -> onSignalMessage(msg) }
        scope.launch(Dispatchers.Default) {
            runCatching { refreshTurnServers() }
            launchSession(isRecovery = false)
        }
        scope.launch(Dispatchers.Default) {
            while (!closed) {
                delay(4 * 60 * 1000L)
                if (closed) break
                if (runCatching { refreshTurnServers() }.isSuccess) {
                    val cfg = buildRtcConfig()
                    active?.pc?.setConfiguration(cfg)
                }
            }
        }
        scope.launch(Dispatchers.Default) {
            while (!closed) {
                delay(5000)
                if (active?.dcOpen == true && active?.pc?.connectionState() == PeerConnection.PeerConnectionState.DISCONNECTED) {
                    triggerInPlaceRestart("periodic-check")
                }
            }
        }
    }

    private fun buildFactory() {
        if (pcFactory != null) return
        val audioAttributes = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
            .build()
        val module = JavaAudioDeviceModule.builder(appContext)
            .setAudioAttributes(audioAttributes)
            .setUseHardwareAcousticEchoCanceler(true)
            .setUseHardwareNoiseSuppressor(false)
            .createAudioDeviceModule()
        adm = module
        pcFactory = PeerConnectionFactory.builder().setAudioDeviceModule(module).createPeerConnectionFactory()
        // 保持媒体音量（扬声器/蓝牙耳机），避免 WebRTC 切到通话听筒声道
        try {
            val am = appContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            am.mode = AudioManager.MODE_NORMAL
            if (!am.isBluetoothA2dpOn) {
                @Suppress("DEPRECATION")
                am.isSpeakerphoneOn = true
            }
        } catch (_: Throwable) {}
    }

    private suspend fun refreshTurnServers() = withContext(Dispatchers.IO) {
        val next = ArrayList<PeerConnection.IceServer>()
        for (s in defaultStun) next.add(PeerConnection.IceServer(s))
        try {
            val req = Request.Builder()
                .url("https://speed.cloudflare.com/turn-creds")
                .header("Origin", "https://speed.cloudflare.com")
                .header("Referer", "https://speed.cloudflare.com/")
                .build()
            music.fairy.providers.Http.client.newCall(req).execute().use { resp ->
                if (resp.isSuccessful) {
                    val data = JSONObject(resp.body?.string() ?: "{}")
                    val username = data.optString("username")
                    val credential = data.optString("credential")
                    if (username.isNotBlank() && credential.isNotBlank()) {
                        val rawUrls = LinkedHashSet<String>()
                        val arr = data.optJSONArray("urls")
                        if (arr != null) for (i in 0 until arr.length()) rawUrls.add(arr.optString(i))
                        else if (data.optString("urls").isNotBlank()) rawUrls.add(data.optString("urls"))
                        rawUrls.add("turn:turn.cloudflare.com:3478?transport=udp")
                        rawUrls.add("turn:turn.cloudflare.com:3478?transport=tcp")
                        rawUrls.add("turn:turn.cloudflare.com:80?transport=tcp")
                        rawUrls.add("turns:turn.cloudflare.com:443?transport=tcp")
                        rawUrls.add("turns:turn.cloudflare.com:5349?transport=tcp")
                        rawUrls.remove("turn:turn.cloudflare.com:443?transport=udp")
                        rawUrls.remove("turn:turn.cloudflare.com:443?transport=tcp")
                        for (u in rawUrls) {
                            if ((u.startsWith("turn:") || u.startsWith("turns:"))) {
                                next.add(PeerConnection.IceServer(u, username, credential))
                            }
                        }
                    }
                }
            }
        } catch (_: Throwable) {}
        if (next.size > 3) {
            synchronized(iceServers) {
                iceServers.clear()
                iceServers.addAll(next)
            }
        }
    }

    private fun buildRtcConfig(): PeerConnection.RTCConfiguration {
        val list = ArrayList<PeerConnection.IceServer>()
        synchronized(iceServers) { list.addAll(iceServers) }
        val cfg = PeerConnection.RTCConfiguration(list)
        cfg.iceCandidatePoolSize = 4
        cfg.bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
        cfg.rtcpMuxPolicy = PeerConnection.RtcpMuxPolicy.REQUIRE
        cfg.tcpCandidatePolicy = PeerConnection.TcpCandidatePolicy.ENABLED
        cfg.audioJitterBufferMaxPackets = 80
        return cfg
    }

    private fun pub(obj: JSONObject) {
        val o = JSONObject(obj.toString())
        o.put("v", 1)
        o.put("room", roomCode)
        o.put("from", "g:" + sig)
        o.put("to", "h")
        roomBus?.publish(o)
    }

    private fun launchSession(isRecovery: Boolean, handoffFrom: Session? = null) {
        if (closed) return
        val gen = ++generation
        val factory = pcFactory ?: run { buildFactory(); pcFactory } ?: return
        val sstreamLabel = "fairy-audio"
        var peer: PeerConnection? = null
        var dataChannel: DataChannel? = null
        val sessionHolder = arrayOfNulls<Session>(1)
        val obs = object : PeerConnection.Observer {
            override fun onSignalingChange(p0: PeerConnection.SignalingState) {}
            override fun onIceConnectionReceivingChange(p0: Boolean) {}
            override fun onIceGatheringChange(p0: PeerConnection.IceGatheringState) {}
            override fun onIceCandidatesRemoved(p0: Array<out IceCandidate>) {}
            override fun onRemoveStream(p0: MediaStream) {}
            override fun onDataChannel(dc: DataChannel) {
                // 房主也可能主动在重协商中开通道
                if (sessionHolder[0] != null) bindDataChannel(sessionHolder[0]!!, dc)
            }
            override fun onRenegotiationNeeded() {}
            override fun onAddStream(p0: MediaStream) {
                p0.audioTracks?.forEach { track ->
                    track.setEnabled(true)
                    try { track.setVolume(if (remoteAudioEnabled) 1.0 else 0.0) } catch (_: Throwable) {}
                }
            }
            override fun onAddTrack(p0: RtpReceiver, p1: Array<out MediaStream>) {
                val tr = p0.track()
                if (tr is AudioTrack) {
                    tr.setEnabled(true)
                    try { tr.setVolume(if (remoteAudioEnabled) 1.0 else 0.0) } catch (_: Throwable) {}
                }
            }
            override fun onIceCandidate(cand: IceCandidate) {
                val s = sessionHolder[0] ?: return
                if (s.gen != generation || closed || cand.sdp.isBlank()) return
                val cObj = JSONObject()
                    .put("candidate", cand.sdp)
                    .put("sdpMid", cand.sdpMid ?: "")
                    .put("sdpMLineIndex", cand.sdpMLineIndex)
                synchronized(s.sentCands) {
                    if (s.seenIce.contains(cand.sdp)) return
                    s.seenIce.add(cand.sdp)
                    if (s.sentCands.size < 64) s.sentCands.add(cObj)
                    val copy = s.sentCands.toList()
                    scope.launch(Dispatchers.Default) { sendIceCandidate(cObj) }
                    // offer 附带合并候选数组，房主端一次性批量消费
                    if (!answerGot && copy.size % 8 == 0) sendOffer(s)
                }
            }
            override fun onIceConnectionChange(st: PeerConnection.IceConnectionState) {}
            override fun onConnectionChange(st: PeerConnection.PeerConnectionState) {
                val s = sessionHolder[0] ?: return
                if (s.gen != generation || closed) return
                when (st) {
                    PeerConnection.PeerConnectionState.CONNECTED -> {
                        synchronized(s) {
                            s.discJob?.cancel(); s.discJob = null
                            s.restartJob?.cancel(); s.restartJob = null
                            s.restartResendJob?.cancel(); s.restartResendJob = null
                            recovering = false
                        }
                        if (s.dcOpen || welcomed) listener.onLinkStatus("链路已建立，正在同步…", welcomed)
                    }
                    PeerConnection.PeerConnectionState.DISCONNECTED -> {
                        if (s.discJob == null || s.discJob?.isActive != true) {
                            s.discJob = scope.launch {
                                delay(8000)
                                if (!closed && s.gen == generation && (active?.pc?.connectionState() == PeerConnection.PeerConnectionState.DISCONNECTED || active?.pc?.iceConnectionState() == PeerConnection.IceConnectionState.DISCONNECTED)) {
                                    if (welcomed) triggerInPlaceRestart("disconnected-8s")
                                }
                            }
                        }
                    }
                    PeerConnection.PeerConnectionState.FAILED -> {
                        if (welcomed) {
                            if (!triggerInPlaceRestart("pc-failed")) {
                                scope.launch { scheduleFullReconnect("ICE 链路失效，正在切换新通道重连…") }
                            }
                        } else {
                            scope.launch { scheduleFullReconnect("跨网打洞未成功，正在更换候选重试…") }
                        }
                    }
                    else -> {}
                }
            }
        }
        peer = factory.createPeerConnection(buildRtcConfig(), obs) ?: run {
            listener.onLinkStatus("无法初始化 WebRTC 连接", false)
            return
        }

        val init = DataChannel.Init().apply {
            ordered = true
            maxRetransmits = -1
        }
        dataChannel = peer.createDataChannel("tg", init)

        // 本地静音轨道（不启用麦克风录制），与桌面客人端 offer 保持 m=audio 结构一致
        try {
            val src = factory.createAudioSource(MediaConstraints())
            val track = factory.createAudioTrack("fairy-out-silent", src)
            track.setEnabled(false)
            peer.setAudioRecording(false)
            peer.setAudioPlayout(true)
            peer.addTrack(track, listOf(sstreamLabel))
        } catch (_: Throwable) {}

        val s = Session(gen, peer, dataChannel)
        sessionHolder[0] = s
        val prevSession = active
        active = s
        if (prevSession != null && prevSession !== s) {
            if (!prevSession.dcOpen) cleanupSession(prevSession)
            else retiringSessions.add(prevSession)
        }
        listener.onLinkStatus(if (isRecovery) "正在恢复与房主的连接…" else "正在呼叫房主…", welcomed)

        bindDataChannel(s, dataChannel)
        createOfferAndSend(s)
        s.offerJob = scope.launch {
            while (!closed && !answerGot && s.gen == generation && !s.remoteSet) {
                delay(2600)
                if (!answerGot && !s.remoteSet) sendOffer(s)
            }
        }
    }

    private fun sendIceCandidate(cObj: JSONObject) {
        if (closed) return
        pub(JSONObject().put("kind", "ice").put("candidate", cObj))
    }

    private fun sendOffer(s: Session) {
        if (s.offerSdp.isBlank() || closed || s.gen != generation) return
        val cands = synchronized(s.sentCands) { JSONArray(s.sentCands.toList()) }
        pub(JSONObject().put("kind", "offer").put("sdp", s.offerSdp).put("candidates", cands).apply {
            if (recovering) put("iceRestart", true)
        })
    }

    private fun createOfferAndSend(s: Session, iceRestart: Boolean = false) {
        if (closed || s.gen != generation || s.pc.signalingState() == PeerConnection.SignalingState.CLOSED) return
        val mc = MediaConstraints()
        if (iceRestart) mc.mandatory.add(MediaConstraints.KeyValuePair("IceRestart", "true"))
        s.pc.createOffer(object : SdpObserver {
            override fun onCreateSuccess(sdp: SessionDescription) {
                if (closed || s.gen != generation) return
                val tuned = tuneOpusSdp(sdp.description)
                s.pc.setLocalDescription(object : SdpObserver {
                    override fun onCreateSuccess(p0: SessionDescription) {}
                    override fun onSetSuccess() {
                        if (closed || s.gen != generation) return
                        val desc = s.pc.localDescription
                        s.offerSdp = desc?.description ?: tuned
                        sendOffer(s)
                        listener.onLinkStatus("正在等待房主应答…", welcomed)
                        s.answerTimerJob?.cancel()
                        s.answerTimerJob = scope.launch {
                            delay(16000)
                            if (!answerGot && !welcomed && s.gen == generation && !closed) {
                                scheduleFullReconnect("暂未收到房主应答，正在切换线路重试…")
                            }
                        }
                    }
                    override fun onCreateFailure(p0: String) { listener.onLinkStatus("设置本地描述失败，重试中", welcomed) }
                    override fun onSetFailure(p0: String) { listener.onLinkStatus("网络协商受阻，正在重试", welcomed) }
                }, SessionDescription(SessionDescription.Type.OFFER, tuned))
            }
            override fun onSetSuccess() {}
            override fun onCreateFailure(p0: String) { listener.onLinkStatus("创建连接请求失败，重试中", welcomed) }
            override fun onSetFailure(p0: String) {}
        }, mc)
    }

    private fun bindDataChannel(s: Session, dc: DataChannel) {
        dc.registerObserver(object : DataChannel.Observer {
            override fun onBufferedAmountChange(p0: Long) {}
            override fun onStateChange() {
                if (s.gen != generation || closed || dc !== s.dc) return
                when (dc.state()) {
                    DataChannel.State.OPEN -> {
                        s.dcOpen = true
                        dcRecovering = false
                        s.dcRecoverTimerJob?.cancel(); s.dcRecoverTimerJob = null
                        // 交接：新通道 open 1.5 秒后关闭旧 PC，期间不中断任何媒体
                        retireOldIfNewer(s)
                        sendHello(s)
                        s.helloJob?.cancel()
                        s.helloJob = scope.launch {
                            var tries = 0
                            while (!closed && !welcomed && s.dcOpen && tries < 5 && s.gen == generation) {
                                delay(2400)
                                if (!welcomed && s.dcOpen) { tries++; sendHello(s) }
                            }
                        }
                        s.pingJob?.cancel()
                        s.pingJob = scope.launch {
                            while (!closed && s.dcOpen && s.gen == generation) {
                                delay(2400)
                                sendJson(s, JSONObject().put("t", "ping").put("cid", System.currentTimeMillis()))
                            }
                        }
                        listener.onLinkStatus("跨网链路已建立，正在同步房间状态…", welcomed)
                    }
                    DataChannel.State.CLOSED, DataChannel.State.CLOSING -> {
                        if (s.dcOpen || active == s) {
                            s.dcOpen = false
                            s.pingJob?.cancel()
                            if (welcomed) recoverDataChannel(s) else if (!closed) scheduleFullReconnect("数据通道断开，正在重连…")
                        }
                    }
                    else -> {}
                }
            }
            override fun onMessage(buffer: DataChannel.Buffer) {
                if (s.gen != generation || closed || dc !== s.dc) return
                try {
                    val bytes = ByteArray(buffer.data.remaining())
                    buffer.data.get(bytes)
                    val msg = JSONObject(String(bytes, Charsets.UTF_8))
                    if (s.gen != generation) return
                    if (msg.optString("t") == "welcome") {
                        welcomed = true
                        answerGot = true
                        recovering = false
                        s.helloJob?.cancel()
                        s.answerTimerJob?.cancel()
                    }
                    listener.onRoomMessage(msg)
                } catch (_: Throwable) {}
            }
        })
    }

    private val retiringSessions = ArrayList<Session>()

    private fun retireOldIfNewer(newS: Session) {
        val prevToClose = retiringSessions.filter { it.gen < newS.gen }.toList()
        if (prevToClose.isEmpty()) return
        scope.launch {
            delay(1500)
            for (p in prevToClose) cleanupSession(p)
        }
    }

    private fun sendHello(s: Session) {
        val from = JSONObject()
            .put("id", selfId)
            .put("name", selfName)
            .put("uid", "")
            .put("deviceId", "android-" + selfId.take(12))
        sendJson(s, JSONObject().put("t", "hello").put("from", from).put("passHash", passHash))
    }

    private fun sendJson(s: Session, obj: JSONObject) {
        try {
            if (s.dc.state() == DataChannel.State.OPEN) {
                val bytes = obj.toString().toByteArray(Charsets.UTF_8)
                s.dc.send(DataChannel.Buffer(ByteBuffer.wrap(bytes), false))
            }
        } catch (_: Throwable) {}
    }

    fun sendData(obj: JSONObject): Boolean {
        val s = active ?: return false
        return try {
            if (s.dc.state() == DataChannel.State.OPEN) {
                sendJson(s, obj)
                true
            } else false
        } catch (_: Throwable) { false }
    }

    private fun onSignalMessage(msg: JSONObject) {
        if (closed) return
        if (msg.optInt("v", 0) != 1 || msg.optString("from") != "h") return
        val to = msg.optString("to")
        if (to != "g:$sig" && to != sig) return
        when (msg.optString("kind")) {
            "answer" -> {
                val s = active ?: return
                if (s.pc.signalingState() != PeerConnection.SignalingState.HAVE_LOCAL_OFFER) return
                val sdp = msg.optString("sdp", "")
                if (sdp.isBlank()) return
                answerGot = true
                s.answerTimerJob?.cancel(); s.answerTimerJob = null
                s.pc.setRemoteDescription(object : SdpObserver {
                    override fun onCreateSuccess(p0: SessionDescription) {}
                    override fun onSetSuccess() {
                        if (closed || s.gen != generation) return
                        s.remoteSet = true
                        s.offerJob?.cancel()
                        flushRemoteIce(s)
                        addRemoteCandidates(s, msg.optJSONArray("candidates"))
                        msg.optJSONObject("candidate")?.let { addRemoteCandidateObj(s, it) }
                        listener.onLinkStatus("已收到房主应答，正在打洞 / 中继连接…", welcomed)
                    }
                    override fun onCreateFailure(p0: String) {}
                    override fun onSetFailure(p0: String) {
                        if (!welcomed) scheduleFullReconnect("远端应答处理失败，正在重试…")
                    }
                }, SessionDescription(SessionDescription.Type.ANSWER, sdp))
            }
            "ice" -> {
                val s = active ?: return
                val list = ArrayList<JSONObject>()
                val arr = msg.optJSONArray("candidates")
                if (arr != null && arr.length() > 0) for (i in 0 until arr.length()) arr.optJSONObject(i)?.let { list.add(it) }
                else msg.optJSONObject("candidate")?.let { list.add(it) }
                for (c in list) {
                    if (s.remoteSet) addRemoteCandidateObj(s, c)
                    else synchronized(s.remoteIceQueue) { if (s.remoteIceQueue.size < 200) s.remoteIceQueue.add(c) }
                }
            }
            "bye" -> {
                if (welcomed) scheduleFullReconnect("房主线路重连中…") else {
                    listener.onTerminalLeave("房主已关闭一起听房间")
                }
            }
            "busy" -> listener.onTerminalLeave(msg.optString("msg", "房间人数已满"))
            "room-locked" -> listener.onTerminalLeave("房间已开启锁定，暂不接受新成员加入")
        }
    }

    private fun flushRemoteIce(s: Session) {
        synchronized(s.remoteIceQueue) {
            for (c in s.remoteIceQueue) addRemoteCandidateObj(s, c)
            s.remoteIceQueue.clear()
        }
    }

    private fun addRemoteCandidates(s: Session, arr: JSONArray?) {
        if (arr == null) return
        for (i in 0 until arr.length()) arr.optJSONObject(i)?.let { addRemoteCandidateObj(s, it) }
    }

    private fun addRemoteCandidateObj(s: Session, c: JSONObject) {
        try {
            val str = c.optString("candidate", "")
            if (str.isBlank()) return
            val sdpMid = c.optString("sdpMid", "")
            val sdpMLine = c.optInt("sdpMLineIndex", 0)
            s.pc.addIceCandidate(IceCandidate(sdpMid, sdpMLine, str))
        } catch (_: Throwable) {}
    }

    private fun triggerInPlaceRestart(reason: String): Boolean {
        val s = active ?: return false
        if (closed || recovering || s.pc.connectionState() == PeerConnection.PeerConnectionState.CLOSED) return false
        recovering = true
        listener.onLinkStatus("网络波动，正在原地恢复连接（保留房间会话）…", welcomed)
        createOfferAndSend(s, iceRestart = true)
        s.restartResendJob?.cancel()
        s.restartResendJob = scope.launch {
            while (!closed && recovering && s.gen == generation) {
                delay(3500)
                if (recovering && !answerGotFresh(s)) sendOffer(s)
            }
        }
        s.restartJob?.cancel()
        s.restartJob = scope.launch {
            delay(30000)
            if (recovering && s.gen == generation && !closed) {
                recovering = false
                recoverDataChannel(s)
            }
        }
        return true
    }

    private fun answerGotFresh(s: Session): Boolean = s.pc.iceConnectionState() == PeerConnection.IceConnectionState.CONNECTED || s.pc.iceConnectionState() == PeerConnection.IceConnectionState.COMPLETED

    private fun recoverDataChannel(s: Session) {
        if (closed || dcRecovering || s.gen != generation || s.pc.connectionState() == PeerConnection.PeerConnectionState.CLOSED) return
        dcRecovering = true
        try {
            val oldDc = s.dc
            val nextDc = s.pc.createDataChannel("tg-r-" + System.currentTimeMillis().toString(36), DataChannel.Init().apply { ordered = true })
            s.dc = nextDc
            s.dcOpen = false
            bindDataChannel(s, nextDc)
            scope.launch {
                delay(800)
                try { oldDc.close() } catch (_: Throwable) {}
            }
            s.dcRecoverTimerJob?.cancel()
            s.dcRecoverTimerJob = scope.launch {
                delay(12000)
                if (!closed && !s.dcOpen && s.gen == generation && active == s) {
                    dcRecovering = false
                    triggerInPlaceRestart("dc-recover-timeout")
                    launchSession(isRecovery = true, handoffFrom = s)
                }
            }
        } catch (_: Throwable) {
            dcRecovering = false
            launchSession(isRecovery = true, handoffFrom = s)
        }
    }

    private var reconnectJob: Job? = null

    private fun scheduleFullReconnect(status: String) {
        if (closed) return
        if (reconnectJob?.isActive == true) return
        listener.onLinkStatus(status, welcomed)
        val attempt = attemptCounter.getAndIncrement()
        reconnectJob = scope.launch {
            val delayMs = Backoff.fullJitterDelay(attempt, baseMs = 1500, capMs = 15000)
            delay(delayMs)
            if (closed) return@launch
            launchSession(isRecovery = true, handoffFrom = active)
        }
    }

    private fun cleanupSession(s: Session) {
        s.offerJob?.cancel(); s.helloJob?.cancel(); s.pingJob?.cancel()
        s.discJob?.cancel(); s.restartJob?.cancel(); s.restartResendJob?.cancel()
        s.answerTimerJob?.cancel(); s.dcRecoverTimerJob?.cancel()
        try { s.dc.close() } catch (_: Throwable) {}
        try { s.pc.close() } catch (_: Throwable) {}
        try { s.pc.dispose() } catch (_: Throwable) {}
    }

    fun setAudioEnabled(on: Boolean) {
        remoteAudioEnabled = on
        for (r in active?.pc?.receivers ?: emptyList()) {
            (r.track() as? AudioTrack)?.let { try { it.setVolume(if (on) 1.0 else 0.0) } catch (_: Throwable) {} }
        }
    }

    fun leave() {
        closed = true
        try { active?.dc?.let { if (it.state() == DataChannel.State.OPEN) sendJson(active!!, JSONObject().put("t", "bye")) } } catch (_: Throwable) {}
        try { roomBus?.close() } catch (_: Throwable) {}
        active?.let { cleanupSession(it) }
        active = null
        try { pcFactory?.dispose() } catch (_: Throwable) {}
        pcFactory = null
        try { adm?.release() } catch (_: Throwable) {}
        adm = null
    }

    companion object {
        fun tuneOpusSdp(sdp: String): String {
            var out = sdp
            val pts = Regex("a=rtpmap:(\\d+)\\s+opus/48000(?:/\\d+)?", RegexOption.IGNORE_CASE)
                .findAll(out).map { it.groupValues[1] }.distinct().toList()
            for (pt in pts) {
                val re = Regex("a=fmtp:$pt\\s+([^\\r\\n]*)", RegexOption.IGNORE_CASE)
                val m = re.find(out)
                val params = LinkedHashMap<String, String>()
                if (m != null) {
                    for (part in m.groupValues[1].split(';')) {
                        val p = part.trim()
                        if (p.isEmpty()) continue
                        val idx = p.indexOf('=')
                        if (idx > 0) params[p.substring(0, idx).trim()] = p.substring(idx + 1).trim() else params[p] = ""
                    }
                }
                params["useinbandfec"] = "1"
                params["usedtx"] = "0"
                out = if (m != null) out.replaceRange(m.range, "a=fmtp:$pt " + params.entries.joinToString(";") { if (it.value.isEmpty()) it.key else "${it.key}=${it.value}" })
                else out.replaceFirst(Regex("(a=rtpmap:$pt\\s+opus/48000[^\\r\\n]*\\r?\\n)", RegexOption.IGNORE_CASE), "$1a=fmtp:$pt useinbandfec=1;usedtx=0\r\n")
            }
            return out
        }
    }
}
