package music.fairy.domain

import music.fairy.transport.RoomCrypto
import org.json.JSONObject

data class RoomMember(val id: String, val name: String)

data class RoomChatItem(val id: String, val name: String, val text: String, val ts: Long)

data class TogetherRoomState(
    val connected: Boolean = false,
    val roomCode: String = "",
    val status: String = "",
    val epoch: Long = 0L,
    val rev: Long = 0L,
    val queueRev: Long = 0L,
    val song: Track? = null,
    val playing: Boolean = false,
    val positionMs: Long = 0L,
    val durationMs: Long = 0L,
    val receivedAtMs: Long = 0L,
    val members: List<RoomMember> = emptyList(),
    val queue: List<Track> = emptyList(),
    val chat: List<RoomChatItem> = emptyList(),
    val allowMemberControl: Boolean = true,
    val allowGuestSongs: Boolean = false,
) {
    fun estimatedPositionMs(nowMs: Long): Long {
        val raw = if (playing && receivedAtMs > 0) positionMs + (nowMs - receivedAtMs) else positionMs
        return if (durationMs > 0) raw.coerceIn(0L, durationMs) else raw.coerceAtLeast(0L)
    }
}

data class ReducerResult(val state: TogetherRoomState, val ignored: Boolean = false, val reason: String = "")

object RoomReducer {

    fun reduce(prev: TogetherRoomState, msg: JSONObject, nowMs: Long): ReducerResult {
        val type = msg.optString("t")
        return when (type) {
            "welcome" -> {
                val epoch = msg.optLong("epoch", prev.epoch)
                if (epoch > 0 && prev.epoch > 0 && epoch < prev.epoch) return ReducerResult(prev, true, "stale-welcome-epoch")
                val sObj = msg.optJSONObject("state")
                val qObj = msg.optJSONObject("queue")
                val songs = qObj?.optJSONArray("songs")?.let { arr ->
                    (0 until arr.length()).mapNotNull { Track.fromJson(arr.optJSONObject(it)) }
                } ?: prev.queue
                val base = applySnapshot(prev, sObj, epoch, nowMs)
                ReducerResult(
                    base.copy(
                        connected = true,
                        queue = songs,
                        queueRev = qObj?.optLong("rev", prev.queueRev) ?: prev.queueRev,
                        chat = parseChat(msg.optJSONArray("chat")),
                        status = "",
                    )
                )
            }
            "state" -> {
                val sObj = msg.optJSONObject("state") ?: msg
                val epoch = sObj.optLong("epoch", msg.optLong("epoch", prev.epoch))
                if (epoch > 0 && prev.epoch > 0 && epoch < prev.epoch) return ReducerResult(prev, true, "stale-epoch")
                val rev = sObj.optLong("rev", prev.rev)
                val sameEpoch = epoch == prev.epoch || epoch == 0L || prev.epoch == 0L
                if (sameEpoch && rev > 0 && prev.rev > 0 && rev < prev.rev) return ReducerResult(prev, true, "stale-rev")
                ReducerResult(applySnapshot(prev, sObj, epoch, nowMs).copy(connected = true))
            }
            "queue" -> {
                val qObj = msg.optJSONObject("q") ?: msg.optJSONObject("queue") ?: msg
                val qRev = qObj.optLong("rev", 0L)
                if (qRev > 0 && prev.queueRev > 0 && qRev < prev.queueRev) return ReducerResult(prev, true, "stale-queue-rev")
                val arr = qObj.optJSONArray("songs") ?: return ReducerResult(prev, true, "no-songs")
                val list = (0 until arr.length()).mapNotNull { Track.fromJson(arr.optJSONObject(it)) }
                ReducerResult(prev.copy(queue = list, queueRev = if (qRev > 0) qRev else prev.queueRev + 1))
            }
            "chat-history" -> {
                val arr = msg.optJSONArray("chat") ?: return ReducerResult(prev, true, "no-chat")
                val items = (0 until arr.length()).mapNotNull { i ->
                    val o = arr.optJSONObject(i) ?: return@mapNotNull null
                    RoomChatItem(o.optString("id", i.toString()), o.optString("name", "听众"), o.optString("text", "").take(500), o.optLong("at", o.optLong("ts", 0L)))
                }
                ReducerResult(prev.copy(chat = items.takeLast(120)))
            }
            "chat-msg", "chat" -> {
                val item = msg.optJSONObject("msg") ?: msg.optJSONObject("chat") ?: msg
                val entry = RoomChatItem(
                    id = item.optString("id", nowMs.toString()),
                    name = item.optString("name", "听众"),
                    text = item.optString("text", "").take(500),
                    ts = item.optLong("at", item.optLong("ts", nowMs)),
                )
                if (entry.text.isBlank() || prev.chat.any { it.id == entry.id }) return ReducerResult(prev, true, "empty-or-dup-chat")
                ReducerResult(prev.copy(chat = (prev.chat + entry).takeLast(120)))
            }
            "pong", "queue-ack", "cmd-ack", "chat-rate-limited" -> ReducerResult(prev)
            "denied", "queue-denied" -> ReducerResult(prev.copy(status = msg.optString("reason", "操作被房主拒绝")))
            "room-auth-fail" -> ReducerResult(prev.copy(connected = false, status = msg.optString("reason", "房间密码不正确")))
            "room-locked" -> ReducerResult(prev.copy(connected = false, status = "房间已开启锁定，暂不接受新成员加入"))
            "busy" -> ReducerResult(prev.copy(connected = false, status = msg.optString("msg", "房间人数已满")))
            "room-auth-required" -> ReducerResult(prev.copy(status = "正在验证房间密码…"))
            "kicked", "bye" -> ReducerResult(prev.copy(connected = false, status = msg.optString("reason", "房间已关闭或已被移出")))
            else -> ReducerResult(prev, true, "unhandled:" + type)
        }
    }

    private fun parseChat(arr: org.json.JSONArray?): List<RoomChatItem> {
        if (arr == null) return emptyList()
        return (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            RoomChatItem(o.optString("id", i.toString()), o.optString("name", "听众"), o.optString("text", "").take(500), o.optLong("ts", 0L))
        }
    }

    private fun applySnapshot(prev: TogetherRoomState, sObj: JSONObject?, epoch: Long, nowMs: Long): TogetherRoomState {
        if (sObj == null) return prev
        val song = Track.fromJson(sObj.optJSONObject("song"))
        val pos = (sObj.optDouble("position", prev.positionMs / 1000.0) * 1000).toLong()
        val dur = (sObj.optDouble("duration", 0.0) * 1000).toLong()
        val membersArr = sObj.optJSONArray("members")
        val members = mutableListOf<RoomMember>()
        if (membersArr != null) {
            for (i in 0 until membersArr.length()) {
                val m = membersArr.optJSONObject(i) ?: continue
                members.add(RoomMember(m.optString("id"), m.optString("name", "听众")))
            }
        }
        val settings = sObj.optJSONObject("settings")
        val effectiveEpoch = if (epoch > 0) epoch else prev.epoch
        val newEpoch = effectiveEpoch > prev.epoch
        return prev.copy(
            epoch = effectiveEpoch,
            rev = if (newEpoch) sObj.optLong("rev", 1L) else sObj.optLong("rev", prev.rev),
            song = song,
            playing = sObj.optBoolean("playing", prev.playing),
            positionMs = pos,
            durationMs = if (dur > 0) dur else song?.durationMs ?: prev.durationMs,
            receivedAtMs = nowMs,
            members = if (membersArr != null) members else prev.members,
            allowMemberControl = settings?.optBoolean("allowMemberControl", prev.allowMemberControl) ?: prev.allowMemberControl,
            allowGuestSongs = settings?.optBoolean("allowGuestSongs", prev.allowGuestSongs) ?: prev.allowGuestSongs,
        )
    }

    fun guestCommand(cmd: String, value: Any? = null, id: String = ""): JSONObject {
        val cid = id.ifEmpty { "m" + System.currentTimeMillis() }
        val o = JSONObject().put("t", "cmd").put("cmd", cmd).put("id", cid).put("cmdId", cid)
        if (value != null) o.put("value", value)
        return o
    }

    fun queueAdd(song: Track, next: Boolean = true, pos: Int = 0): JSONObject =
        JSONObject()
            .put("t", "queue-add")
            .put("id", "qa-" + RoomCrypto.randomHex(4) + "-" + System.currentTimeMillis().toString(36))
            .put("song", song.toJson())
            .put("next", next)
            .put("pos", pos)

    fun chatSend(text: String): JSONObject =
        JSONObject().put("t", "chat").put("text", text.take(300)).put("id", "ch-" + System.currentTimeMillis().toString(36))
}
