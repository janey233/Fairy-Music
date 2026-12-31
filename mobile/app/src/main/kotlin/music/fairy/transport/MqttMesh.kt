package music.fairy.transport

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import kotlinx.coroutines.*
import music.fairy.domain.Backoff
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.TimeUnit

/**
 * 原生 MQTT 3.1.1 over WSS 多 Broker 冗余会话 + ntfy 443 HTTPS SSE 备用桥：
 * - 4 个公共 Broker 同时订阅同一主题（跨运营商冗余投递，mid 去重 180s / 1200 条上限）
 * - 全抖动指数退避重连 + 系统网络恢复回调立即唤醒（断网不等 TCP 超时）
 * - CONNACK 门控 + 断线自动重订阅 + ntfy 大 SDP 分片（1600 字符 / 片，最多 48 片）
 */
class MqttMesh(private val appContext: Context, private val scope: CoroutineScope) {
    private inner class BrokerState(val url: String) {
        @Volatile var ws: WebSocket? = null
        @Volatile var connected: Boolean = false
        @Volatile var ready: Boolean = false
        @Volatile var attempt: Int = 0
        @Volatile var lastInAt: Long = 0L
        @Volatile var job: Job? = null
        val pendingPids: MutableMap<Int, String> = ConcurrentHashMap()
        val outQueue: ArrayDeque<ByteArray> = ArrayDeque()
        val buffer: ByteArrayOutputStream = ByteArrayOutputStream()
    }

    private val okHttp: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .writeTimeout(10, TimeUnit.SECONDS)
        .pingInterval(15, TimeUnit.SECONDS)
        .build()

    companion object {
        val BROKERS = listOf(
            "wss://broker.emqx.io:8084/mqtt",
            "wss://test.mosquitto.org:8081/mqtt",
            "wss://broker.hivemq.com:8884/mqtt",
            "wss://mqtt.eclipseprojects.io/mqtt",
        )
        const val NTY_HOST = "https://ntfy.sh"
        const val NTY_CHUNK = 1600
        const val NTY_MAX_PARTS = 48
    }

    private val brokers = BROKERS.associateWith { BrokerState(it) }.toMutableMap()
    private val topicRefs = ConcurrentHashMap<String, Int>()
    private val listeners = ConcurrentHashMap<String, MutableSet<(String, JSONObject) -> Unit>>()
    private val pidCounter = AtomicInteger(1)
    private val seenMid = LinkedHashMap<String, Long>()
    private val ntfyChunks = HashMap<String, ChunkBox>()
    private data class ChunkBox(val total: Int, val parts: HashMap<Int, String>, var at: Long)
    @Volatile private var closed = false
    @Volatile var ntfyCircuitUntil: Long = 0L
        private set
    @Volatile private var ntfyFailStreak = 0
    private val ntfyJobs = ConcurrentHashMap<String, Job>()
    private val _msgCount = java.util.concurrent.atomic.AtomicLong(0)
    val msgCount: Long get() = _msgCount.get()

    private val connectivityCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) { wakeAll() }
        override fun onLost(network: Network) {
            for (b in brokers.values) { try { b.ws?.cancel() } catch (_: Throwable) {} }
        }
    }

    init {
        try {
            val cm = appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            val req = NetworkRequest.Builder().addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build()
            cm.registerNetworkCallback(req, connectivityCallback)
        } catch (_: Throwable) {}
        scope.launch(Dispatchers.Default) {
            while (!closed) {
                delay(20000)
                if (closed) break
                for (b in brokers.values) {
                    val now = System.currentTimeMillis()
                    if (b.connected && b.ready && now - b.lastInAt > 70000) {
                        try { b.ws?.close(1000, "stale") } catch (_: Throwable) {}
                    } else if (b.connected) {
                        try { b.ws?.send(ByteString.of(*MqttPacketCodec.pingReqPacket())) } catch (_: Throwable) {}
                    }
                }
            }
        }
    }

    fun readyBrokerCount(): Int = brokers.values.count { it.connected && it.ready }

    private fun addListener(topic: String, cb: (String, JSONObject) -> Unit) {
        synchronized(listeners) {
            val set = listeners.getOrPut(topic) { Collections.synchronizedSet(HashSet()) }
            set.add(cb)
            topicRefs[topic] = (topicRefs[topic] ?: 0) + 1
        }
        for (b in brokers.values) {
            if (b.ws == null) connect(b)
            else if (b.connected && b.ready) sendSubscribe(b, topic)
        }
        openNtfyFor(topic)
    }

    private fun removeListener(topic: String, cb: (String, JSONObject) -> Unit) {
        val left: Int
        synchronized(listeners) {
            listeners[topic]?.remove(cb)
            val n = ((topicRefs[topic] ?: 1) - 1).coerceAtLeast(0)
            if (n == 0) { topicRefs.remove(topic); listeners.remove(topic) } else topicRefs[topic] = n
            left = n
        }
        if (left == 0) ntfyJobs.remove(topic)?.cancel()
    }

    private fun connect(b: BrokerState) {
        if (closed || b.ws != null) return
        val clientId = "fairyA_" + RoomCrypto.randomHex(6)
        val req = Request.Builder().url(b.url).header("Sec-WebSocket-Protocol", "mqtt").build()
        val ws: WebSocket? = try {
            okHttp.newWebSocket(req, object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    if (b.ws !== webSocket) return
                    b.lastInAt = System.currentTimeMillis()
                    try { webSocket.send(ByteString.of(*MqttPacketCodec.connectPacket(clientId))) } catch (_: Throwable) {}
                }

                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                    if (b.ws !== webSocket) return
                    b.lastInAt = System.currentTimeMillis()
                    handleIncoming(b, bytes.toByteArray())
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    if (b.ws !== webSocket) return
                    onDown(b)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    if (b.ws !== webSocket) return
                    onDown(b)
                }
            })
        } catch (_: Throwable) { null }
        if (ws == null) onDown(b) else b.ws = ws
    }

    private fun handleIncoming(b: BrokerState, bytes: ByteArray) {
        synchronized(b.buffer) {
            b.buffer.write(bytes)
            val arr = b.buffer.toByteArray()
            val parsed = MqttPacketCodec.parseAvailable(arr)
            b.buffer.reset()
            if (parsed.consumed < arr.size) b.buffer.write(arr, parsed.consumed, arr.size - parsed.consumed)
            for (p in parsed.packets) {
                when (p.type) {
                    0x20 -> {
                        val code = if (p.body.size >= 2) p.body[1].toInt() and 0xFF else 0
                        if (code == 0) {
                            b.connected = true
                            b.ready = true
                            b.attempt = 0
                            for (topic in topicRefs.keys) if ((topicRefs[topic] ?: 0) > 0) sendSubscribe(b, topic)
                            synchronized(b.outQueue) {
                                val it = b.outQueue.iterator()
                                while (it.hasNext()) {
                                    val data = it.next()
                                    try { if (b.ws?.send(ByteString.of(*data)) == true) it.remove() else break } catch (_: Throwable) { break }
                                }
                            }
                        }
                    }
                    0x90 -> { val pid = MqttPacketCodec.subackPid(p); if (pid != null) b.pendingPids.remove(pid) }
                    0x30 -> {
                        val pair = MqttPacketCodec.unpackPublish(p) ?: continue
                        val obj = try { JSONObject(pair.second) } catch (_: Throwable) { continue }
                        if (obj.optInt("enc", 0) == 0) dispatchEncryptedAware(pair.first, obj)
                    }
                }
            }
        }
    }

    private fun dispatchEncryptedAware(topic: String, wire: JSONObject) {
        // MQTT 订阅回调统一收到外层 wire（可能含 enc=1 或已解密密文由专属订阅处理）
        val snapshot: List<(String, JSONObject) -> Unit>
        synchronized(listeners) { snapshot = listeners[topic]?.toList() ?: emptyList() }
        for (cb in snapshot) {
            try { cb(topic, wire) } catch (_: Throwable) {}
        }
    }

    private fun sendSubscribe(b: BrokerState, topic: String) {
        val pid = pidCounter.getAndIncrement() % 65000 + 1
        b.pendingPids[pid] = topic
        val pkt = MqttPacketCodec.subscribePacket(pid, topic)
        try { b.ws?.send(ByteString.of(*pkt)) } catch (_: Throwable) {}
    }

    private fun onDown(b: BrokerState) {
        b.ws = null
        b.connected = false
        b.ready = false
        b.pendingPids.clear()
        if (closed) return
        if (b.job == null || !b.job!!.isActive) {
            b.job = scope.launch(Dispatchers.IO) {
                val d = Backoff.fullJitterDelay(b.attempt++, baseMs = 1500, capMs = 20000)
                delay(d)
                if (!closed && b.ws == null) connect(b)
            }
        }
    }

    fun wakeAll() {
        if (closed) return
        for (b in brokers.values) {
            if (!b.connected || b.ws == null) {
                try { b.ws?.cancel() } catch (_: Throwable) {}
                b.ws = null
                b.connected = false
                b.ready = false
                connect(b)
            } else {
                try { b.ws?.send(ByteString.of(*MqttPacketCodec.pingReqPacket())) } catch (_: Throwable) {}
            }
        }
    }

    // ---------------- 房间总线（自动处理加密信封与 mid 去重） ----------------
    fun subscribeRoom(roomCode: String, secret: String, onPlain: (JSONObject) -> Unit): RoomBus {
        val topic = if (secret.isNotBlank()) RoomCrypto.secureTopic(roomCode, secret) else RoomCrypto.legacyTopic(roomCode)
        val cb: (String, JSONObject) -> Unit = { _, wire ->
            if (wire.optInt("enc", 0) == 1) {
                if (secret.isNotBlank()) {
                    val plain = RoomCrypto.decryptEnvelope(secret, wire, topic)
                    if (plain != null) deliverIfFresh(topic, plain, onPlain)
                }
            } else {
                if (secret.isBlank()) deliverIfFresh(topic, wire, onPlain)
            }
        }
        synchronized(listeners) {
            val set = listeners.getOrPut(topic) { Collections.synchronizedSet(HashSet()) }
            set.add(cb)
            topicRefs[topic] = (topicRefs[topic] ?: 0) + 1
        }
        for (b in brokers.values) {
            if (b.ws == null) connect(b) else if (b.connected && b.ready) sendSubscribe(b, topic)
        }
        openNtfyFor(topic)
        return RoomBus(this, topic, secret) { removeListener(topic, cb) }
    }

    private fun deliverIfFresh(topic: String, plain: JSONObject, onPlain: (JSONObject) -> Unit) {
        val mid = plain.optString("mid", "")
        if (mid.isNotEmpty()) {
            synchronized(seenMid) {
                val now = System.currentTimeMillis()
                val prev = seenMid[mid]
                if (prev != null && now - prev < 180000L) return
                seenMid[mid] = now
                while (seenMid.size > 1200) { val k = seenMid.keys.iterator().next(); seenMid.remove(k) }
            }
        }
        _msgCount.incrementAndGet()
        onPlain(plain)
    }

    class RoomBus(val mesh: MqttMesh, val topic: String, val secret: String, private val unsub: () -> Unit) {
        fun publish(obj: JSONObject): Boolean = mesh.publishTo(topic, secret, obj)
        fun close() = unsub()
    }

    fun publishTo(topic: String, secret: String, obj: JSONObject): Boolean {
        val plain = JSONObject(obj.toString())
        val mid = plain.optString("mid").ifBlank { "m" + RoomCrypto.randomHex(5) + System.currentTimeMillis().toString(36).takeLast(4) }
        plain.put("mid", mid)
        val wire: JSONObject = if (secret.isNotBlank()) {
            try { RoomCrypto.encryptEnvelope(secret, plain, topic, null, mid) } catch (_: Throwable) { return false }
        } else plain
        val json = wire.toString()
        val bytes = MqttPacketCodec.publishPacket(topic, json)
        var any = false
        for (b in brokers.values) {
            if (b.connected && b.ready && b.ws != null) {
                try { if (b.ws!!.send(ByteString.of(*bytes))) any = true } catch (_: Throwable) {}
            }
        }
        sendNtfy(topic, json)
        return any
    }

    // ---------------- ntfy 443 HTTPS SSE 备用通道 ----------------
    private fun ntfyTopicName(topic: String): String {
        fun hashHex(str: String, seed: Int): String {
            var h = seed
            for (ch in str) { h = h xor ch.code; h = h * 0x01000193 }
            return (h.toLong() and 0xFFFFFFFFL).toString(16).padStart(8, '0')
        }
        return "fmsig-" + hashHex(topic, 0x811c9dc5.toInt()) + hashHex("fm:" + topic, 0x7f4a7c15)
    }

    private fun openNtfyFor(topic: String) {
        if (closed || System.currentTimeMillis() < ntfyCircuitUntil || ntfyJobs.containsKey(topic)) return
        val nTopic = ntfyTopicName(topic)
        ntfyJobs[topic] = scope.launch(Dispatchers.IO) {
            var openedOnce = false
            while (!closed && isActive && (topicRefs[topic] ?: 0) > 0 && System.currentTimeMillis() >= ntfyCircuitUntil) {
                val req = Request.Builder().url(NTY_HOST + "/" + nTopic + "/sse").build()
                val call = okHttp.newCall(req)
                try {
                    call.execute().use { resp ->
                        if (!resp.isSuccessful || resp.body == null) throw RuntimeException("ntfy status " + resp.code)
                        openedOnce = true
                        ntfyFailStreak = 0
                        val src = resp.body!!.source()
                        while (!closed && isActive) {
                            val line = src.readUtf8Line() ?: break
                            if (!line.startsWith("data:")) continue
                            val data = line.removePrefix("data:").trim()
                            try {
                                val ev = JSONObject(data)
                                if (ev.optString("event") == "message") handleNtfyWire(topic, ev.optString("message"))
                            } catch (_: Throwable) {}
                        }
                    }
                } catch (_: Throwable) {
                    if (!openedOnce) {
                        ntfyFailStreak++
                        if (ntfyFailStreak >= 3) { ntfyCircuitUntil = System.currentTimeMillis() + 5 * 60 * 1000L; break }
                    }
                }
                if (isActive && !closed) delay(3000)
            }
        }
    }

    private fun handleNtfyWire(topic: String, raw: String) {
        val obj = try { JSONObject(raw) } catch (_: Throwable) { return }
        if (obj.has("__np") && obj.optJSONArray("__np") != null) {
            val arr = obj.optJSONArray("__np")!!
            val cid = arr.optString(0)
            val idx = arr.optInt(1, -1)
            val total = arr.optInt(2, -1)
            val p = obj.optString("p")
            if (cid.length !in 5..24 || idx < 0 || total < 1 || total > NTY_MAX_PARTS || idx >= total) return
            val now = System.currentTimeMillis()
            val joinedWhole: String? = synchronized(ntfyChunks) {
                ntfyChunks.entries.removeAll { now - it.value.at > 20000 }
                if (!ntfyChunks.containsKey(cid) && ntfyChunks.size >= 120) return
                val box = ntfyChunks.getOrPut(cid) { ChunkBox(total, HashMap(), now) }
                box.at = now
                box.parts[idx] = p
                if (box.parts.size == box.total) {
                    ntfyChunks.remove(cid)
                    buildString { for (i in 0 until total) append(box.parts[i] ?: "") }
                } else null
            }
            if (joinedWhole != null) {
                try {
                    val whole = JSONObject(joinedWhole)
                    // 路由给监听者：若为加密信封由订阅 cb 解密
                    val list: List<(String, JSONObject) -> Unit>
                    synchronized(listeners) { list = listeners[topic]?.toList() ?: emptyList() }
                    for (cb in list) try { cb(topic, whole) } catch (_: Throwable) {}
                } catch (_: Throwable) {}
            }
            return
        }
        val list: List<(String, JSONObject) -> Unit>
        synchronized(listeners) { list = listeners[topic]?.toList() ?: emptyList() }
        for (cb in list) try { cb(topic, obj) } catch (_: Throwable) {}
    }

    private fun sendNtfy(topic: String, json: String) {
        if (System.currentTimeMillis() < ntfyCircuitUntil) return
        val bodies = mutableListOf<String>()
        if (json.length <= 3200) bodies.add(json)
        else {
            val total = (json.length + NTY_CHUNK - 1) / NTY_CHUNK
            if (total > NTY_MAX_PARTS) return
            val cid = "c" + RoomCrypto.randomHex(5)
            for (i in 0 until total) {
                val piece = json.substring(i * NTY_CHUNK, minOf((i + 1) * NTY_CHUNK, json.length))
                bodies.add(JSONObject().put("__np", org.json.JSONArray().put(cid).put(i).put(total)).put("p", piece).toString())
            }
        }
        val nTopic = ntfyTopicName(topic)
        for (body in bodies.take(16)) {
            scope.launch(Dispatchers.IO) {
                try {
                    val rb = body.toRequestBody("text/plain; charset=utf-8".toMediaType())
                    okHttp.newCall(Request.Builder().url(NTY_HOST + "/" + nTopic).post(rb).build()).execute().use { r ->
                        if (r.code == 429) ntfyCircuitUntil = System.currentTimeMillis() + 30000L
                    }
                } catch (_: Throwable) {}
            }
        }
    }

    fun close() {
        closed = true
        for (j in ntfyJobs.values) j.cancel()
        ntfyJobs.clear()
        for (b in brokers.values) { try { b.ws?.close(1000, "bye") } catch (_: Throwable) {} }
        try {
            val cm = appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            cm.unregisterNetworkCallback(connectivityCallback)
        } catch (_: Throwable) {}
    }
}
