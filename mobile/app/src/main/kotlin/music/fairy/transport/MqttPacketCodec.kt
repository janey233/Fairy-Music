package music.fairy.transport

import java.io.ByteArrayOutputStream

data class MqttPacket(val type: Int, val flags: Int, val body: ByteArray) {
    override fun equals(other: Any?): Boolean =
        other is MqttPacket && type == other.type && flags == other.flags && body.contentEquals(other.body)
    override fun hashCode(): Int = 31 * (31 * type + flags) + body.contentHashCode()
}

object MqttPacketCodec {
    fun encodeString(s: String): ByteArray {
        val b = s.toByteArray(Charsets.UTF_8)
        require(b.size <= 65535)
        return byteArrayOf((b.size ushr 8).toByte(), (b.size and 255).toByte()) + b
    }

    fun encodeLength(len: Int): ByteArray {
        require(len >= 0)
        val out = ByteArrayOutputStream()
        var n = len
        do {
            var b = n % 128
            n /= 128
            if (n > 0) b = b or 128
            out.write(b)
        } while (n > 0)
        return out.toByteArray()
    }

    fun packet(firstByte: Int, body: ByteArray): ByteArray =
        byteArrayOf(firstByte.toByte()) + encodeLength(body.size) + body

    fun connectPacket(clientId: String, keepAliveSec: Int = 30): ByteArray {
        val vh = byteArrayOf(0, 4, 0x4D, 0x51, 0x54, 0x54, 4, 0x02, 0, keepAliveSec.toByte())
        return packet(0x10, vh + encodeString(clientId))
    }

    fun subscribePacket(pid: Int, topic: String): ByteArray {
        val pidBytes = byteArrayOf((pid ushr 8).toByte(), (pid and 255).toByte())
        return packet(0x82, pidBytes + encodeString(topic) + byteArrayOf(0))
    }

    fun publishPacket(topic: String, payload: String): ByteArray =
        packet(0x30, encodeString(topic) + payload.toByteArray(Charsets.UTF_8))

    fun pingReqPacket(): ByteArray = byteArrayOf(0xC0.toByte(), 0)

    data class ParseResult(val packets: List<MqttPacket>, val consumed: Int)

    fun parseAvailable(buf: ByteArray): ParseResult {
        val packets = mutableListOf<MqttPacket>()
        var off = 0
        while (off < buf.size) {
            val type = buf[off].toInt() and 0xF0
            val flags = buf[off].toInt() and 0x0F
            var mul = 1
            var value = 0
            var i = off + 1
            var complete = false
            var malformed = false
            while (i < buf.size && i < off + 5) {
                val b = buf[i].toInt() and 0xFF
                value += (b and 127) * mul
                mul *= 128
                if (b and 128 == 0) { complete = true; i++; break }
                i++
            }
            if (!complete) {
                if (i - (off + 1) >= 4) { off = i; malformed = true }
                if (!malformed) break else continue
            }
            if (i + value > buf.size) break
            packets.add(MqttPacket(type, flags, buf.copyOfRange(i, i + value)))
            off = i + value
        }
        return ParseResult(packets, off)
    }

    fun unpackPublish(p: MqttPacket): Pair<String, String>? {
        if (p.type != 0x30 || p.body.size < 2) return null
        val tlen = ((p.body[0].toInt() and 0xFF) shl 8) or (p.body[1].toInt() and 0xFF)
        if (2 + tlen > p.body.size) return null
        val topic = String(p.body, 2, tlen, Charsets.UTF_8)
        var start = 2 + tlen
        val qos = (p.flags shr 1) and 3
        if (qos > 0) start += 2
        if (start > p.body.size) return null
        return topic to String(p.body, start, p.body.size - start, Charsets.UTF_8)
    }

    fun subackPid(p: MqttPacket): Int? {
        if (p.type != 0x90 || p.body.size < 2) return null
        return ((p.body[0].toInt() and 0xFF) shl 8) or (p.body[1].toInt() and 0xFF)
    }
}
