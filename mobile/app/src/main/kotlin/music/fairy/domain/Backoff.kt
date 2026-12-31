package music.fairy.domain

object Backoff {
    /** 完整全抖动指数退避：均匀随机 [0, min(cap, base * 2^attempt))，防止全网同时重连惊群 */
    fun fullJitterDelay(attempt: Int, baseMs: Long = 1000L, capMs: Long = 30000L, random: () -> Double = { Math.random() }): Long {
        val a = attempt.coerceIn(0, 12)
        val exp = minOf(capMs, baseMs * (1L shl a))
        return (random().coerceIn(0.0, 0.999999) * exp).toLong().coerceIn(0L, capMs)
    }
}
