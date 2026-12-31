package music.fairy.transport

import org.json.JSONObject
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

object RoomCrypto {
    private val rng = SecureRandom()

    fun sha256Hex(s: String): String =
        MessageDigest.getInstance("SHA-256").digest(s.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }

    fun sha256Bytes(s: String): ByteArray = MessageDigest.getInstance("SHA-256").digest(s.toByteArray(Charsets.UTF_8))

    fun b64UrlEncode(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    fun b64UrlDecode(s: String): ByteArray = Base64.getUrlDecoder().decode(s)

    fun secureTopic(roomCode: String, secret: String): String {
        val room = roomCode.trim().uppercase()
        return "fairymusic/listen/v3/" + sha256Hex("fm-topic-v3:" + room + ":" + secret).take(28)
    }

    fun legacyTopic(roomCode: String): String = "fairymusic/listen/v2/" + roomCode.trim().uppercase()

    fun hashRoomPassword(roomCode: String, pwd: String): String {
        val clean = pwd.trim()
        if (clean.isEmpty()) return ""
        return sha256Hex("fm-room-pass-v1:" + roomCode.trim().uppercase() + ":" + clean)
    }

    fun randomHex(bytesCount: Int): String {
        val b = ByteArray(bytesCount)
        rng.nextBytes(b)
        return b.joinToString("") { "%02x".format(it) }
    }

    fun encryptEnvelope(secret: String, plainObj: JSONObject, aadTopic: String, ivBytes: ByteArray? = null, outerMid: String? = null): JSONObject {
        val iv = ivBytes ?: ByteArray(12).also { rng.nextBytes(it) }
        require(iv.size == 12)
        return encryptPlaintext(secret, plainObj.toString().toByteArray(Charsets.UTF_8), aadTopic, iv, outerMid ?: plainObj.optString("mid", ""))
    }

    fun encryptPlaintext(secret: String, plainBytes: ByteArray, aadTopic: String, ivBytes: ByteArray? = null, outerMid: String? = null): JSONObject {
        val iv = ivBytes ?: ByteArray(12).also { rng.nextBytes(it) }
        require(iv.size == 12)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(sha256Bytes(secret), "AES"), GCMParameterSpec(128, iv))
        if (aadTopic.isNotEmpty()) cipher.updateAAD(aadTopic.toByteArray(Charsets.UTF_8))
        val ct = cipher.doFinal(plainBytes)
        val out = JSONObject().put("v", 1).put("enc", 1).put("iv", b64UrlEncode(iv)).put("ct", b64UrlEncode(ct))
        if (!outerMid.isNullOrEmpty()) out.put("mid", outerMid)
        return out
    }

    fun decryptEnvelope(secret: String, env: JSONObject, aadTopic: String): JSONObject? {
        return try {
            if (env.optInt("enc", 0) != 1) return null
            val iv = b64UrlDecode(env.optString("iv"))
            val ct = b64UrlDecode(env.optString("ct"))
            if (iv.size != 12 || ct.size < 16) return null
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(sha256Bytes(secret), "AES"), GCMParameterSpec(128, iv))
            if (aadTopic.isNotEmpty()) cipher.updateAAD(aadTopic.toByteArray(Charsets.UTF_8))
            val pt = cipher.doFinal(ct)
            JSONObject(String(pt, Charsets.UTF_8))
        } catch (_: Throwable) {
            null
        }
    }
}
