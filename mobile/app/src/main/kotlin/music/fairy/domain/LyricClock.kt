package music.fairy.domain

data class LyricLine(
    val timeMs: Long,
    val text: String,
    val trans: String = "",
)

object LyricClock {
    private val tagRegex = Regex("""\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?]""")

    fun parse(lrc: String?, tlyric: String? = null): List<LyricLine> {
        if (lrc.isNullOrBlank()) return emptyList()
        val main = mutableListOf<LyricLine>()
        for (raw in lrc.lines()) {
            val line = raw.trim()
            val matches = tagRegex.findAll(line).toList()
            if (matches.isEmpty()) continue
            val text = line.replace(tagRegex, "").trim()
            for (m in matches) {
                val mm = m.groupValues[1].toLongOrNull() ?: continue
                val ss = m.groupValues[2].toLongOrNull() ?: continue
                val fracStr = m.groupValues[3]
                val fracMs = when {
                    fracStr.isEmpty() -> 0L
                    fracStr.length == 1 -> fracStr.toLong() * 100
                    fracStr.length == 2 -> fracStr.toLong() * 10
                    else -> fracStr.take(3).toLong()
                }
                val timeMs = (mm * 60 + ss) * 1000 + fracMs
                main.add(LyricLine(timeMs, text))
            }
        }
        val sorted = main.sortedBy { it.timeMs }.toMutableList()
        if (!tlyric.isNullOrBlank()) {
            val trans = parse(tlyric, null)
            for (t in trans) {
                var bestIdx = -1
                var bestDiff = Long.MAX_VALUE
                for ((idx, m) in sorted.withIndex()) {
                    val diff = kotlin.math.abs(m.timeMs - t.timeMs)
                    if (diff < bestDiff) { bestDiff = diff; bestIdx = idx }
                }
                if (bestIdx >= 0 && bestDiff <= 600) sorted[bestIdx] = sorted[bestIdx].copy(trans = t.text)
            }
        }
        return sorted
    }

    /** 二分查找当前行索引，未到第一句返回 -1 */
    fun indexAt(lines: List<LyricLine>, positionMs: Long): Int {
        if (lines.isEmpty()) return -1
        var lo = 0
        var hi = lines.lastIndex
        var ans = -1
        while (lo <= hi) {
            val mid = (lo + hi) ushr 1
            if (lines[mid].timeMs <= positionMs) { ans = mid; lo = mid + 1 }
            else hi = mid - 1
        }
        return ans
    }
}
