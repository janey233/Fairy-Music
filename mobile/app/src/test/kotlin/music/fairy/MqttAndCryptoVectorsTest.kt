package music.fairy

import music.fairy.transport.MqttPacketCodec
import music.fairy.transport.RoomCrypto
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File

class MqttAndCryptoVectorsTest {
    private fun hexToBytes(hex: String): ByteArray = ByteArray(hex.length / 2) { hex.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
    private fun bytesToHex(b: ByteArray): String = b.joinToString("") { "%02x".format(it) }

    private fun vectorsJson(): JSONObject {
        val f = File("../../contracts/together-vectors.json")
        assertTrue("vectors file exists at " + f.absolutePath, f.exists())
        return JSONObject(f.readText(Charsets.UTF_8))
    }

    @Test fun mqttBytesMatchDesktopExactHex() {
        val m = vectorsJson().getJSONObject("mqtt")
        val cp = MqttPacketCodec.connectPacket(m.getString("clientId"))
        assertEquals(m.getString("connectHex"), bytesToHex(cp))
        val sp = MqttPacketCodec.subscribePacket(7, m.getString("topic"))
        assertEquals(m.getString("subscribePid7Hex"), bytesToHex(sp))
        val pp = MqttPacketCodec.publishPacket(m.getString("pubTopic"), m.getString("publishJson"))
        assertEquals(m.getString("publishHex"), bytesToHex(pp))

        val all = cp + sp + pp
        val p1 = MqttPacketCodec.parseAvailable(all.copyOfRange(0, all.size - 3))
        assertEquals(2, p1.packets.size)
        val remain = all.copyOfRange(p1.consumed, all.size)
        val p2 = MqttPacketCodec.parseAvailable(remain)
        assertEquals(1, p2.packets.size)
        assertEquals(all.size, p1.consumed + p2.consumed)

        val pub = MqttPacketCodec.parseAvailable(pp)
        val up = MqttPacketCodec.unpackPublish(pub.packets[0])!!
        assertEquals(m.getString("pubTopic"), up.first)
        assertEquals(m.getString("publishJson"), up.second)
    }

    @Test fun aesGcmEnvelopeMatchesDesktopVectorAndPasswordHash() {
        val t = vectorsJson().getJSONObject("together")
        val secret = t.getString("secret")
        val room = t.getString("room")
        assertEquals(t.getString("topic"), RoomCrypto.secureTopic(room, secret))
        assertEquals(t.getString("passHash"), RoomCrypto.hashRoomPassword(room, "secret123"))

        val iv = hexToBytes(t.getString("fixedIvHex"))
        // 逐字节向量需与 Node JSON.stringify 的插入顺序一致；线上互通由解密端 JSON.parse 保证不受键序影响
        val canonicalJson = "{\"v\":1,\"room\":\"ABC123\",\"from\":\"g:GABCD2345\",\"to\":\"h\",\"kind\":\"offer\",\"sdp\":\"v=0\\r\\no=- 1 1 IN IP4 127.0.0.1\\r\\n\",\"candidates\":[{\"candidate\":\"candidate:1 1 UDP 2130706431 192.168.1.10 50000 typ host\"}]}"
        val enc = RoomCrypto.encryptPlaintext(secret, canonicalJson.toByteArray(Charsets.UTF_8), t.getString("topic"), iv, "vec-0001")
        assertEquals(t.getJSONObject("plainObj").toString().length, canonicalJson.length)
        assertEquals(t.getJSONObject("envelope").getString("ct"), enc.getString("ct"))
        assertEquals(t.getJSONObject("envelope").getString("iv"), enc.getString("iv"))

        val dec = RoomCrypto.decryptEnvelope(secret, t.getJSONObject("envelope"), t.getString("topic"))
        assertNotNull(dec)
        assertEquals("ABC123", dec!!.getString("room"))
        assertNull(RoomCrypto.decryptEnvelope(secret, t.getJSONObject("envelope"), t.getString("legacyTopic")))
    }
}
