package music.fairy.domain

/**
 * 与电脑端 shared/track-match.js 同源的全局同曲置信度评分器（Kotlin 移植）。
 * 版本修饰词只从括号内片段与连字符尾部片段识别，不对整首歌名误杀。
 */
object TrackMatch {
    private val versionPatterns: List<Pair<String, Regex>> = listOf(
        "dj" to Regex("(?:^|[^a-z0-9])dj(?:版|mix|remix|舞曲|慢摇|串烧)?(?:$|[^a-z0-9])", RegexOption.IGNORE_CASE),
        "remix" to Regex("\\bremix\\b|混音|重混|\\bbootleg\\b|\\bmashup\\b", RegexOption.IGNORE_CASE),
        "cover" to Regex("翻唱|翻自|(?:^|[^a-z])cover(?:$|[^a-z])", RegexOption.IGNORE_CASE),
        "live" to Regex("现场版?|演唱会版?|演唱会|音乐会|(?:^|[^a-z])live(?:版|现场)?(?:$|[^a-z])|\\bunplugged\\b|\\bconcert\\b", RegexOption.IGNORE_CASE),
        "accompaniment" to Regex("伴奏版?|伴唱|卡拉ok|\\bkaraoke\\b|消音版?", RegexOption.IGNORE_CASE),
        "instrumental" to Regex("纯音乐|纯享版?|器乐版?|(?:^|[^a-z])instrumental(?:$|[^a-z])|(?:^|[^a-z])inst\\.?(?:版)?(?:$|[^a-z])", RegexOption.IGNORE_CASE),
        "speed" to Regex("变速版?|加速版?|降速版?|慢速版?|慢摇版?|sped\\s*up|speed\\s*up|nightcore|slowed|降调|升调|降key|升key|调高|调低", RegexOption.IGNORE_CASE),
        "clip" to Regex("片段版?|剪辑版?|截取版?|试听版?|高潮版?|副歌版?|(?:^|[^a-z0-9])30\\s*秒|\\b1\\s*分钟", RegexOption.IGNORE_CASE),
        "piano" to Regex("钢琴版?|钢琴曲|(?:^|[^a-z])piano(?:$|[^a-z])", RegexOption.IGNORE_CASE),
        "guitar" to Regex("吉他版?|吉他曲|(?:^|[^a-z])guitar(?:$|[^a-z])", RegexOption.IGNORE_CASE),
        "acoustic" to Regex("(?:^|[^a-z])acoustic(?:$|[^a-z])|不插电", RegexOption.IGNORE_CASE),
        "demo" to Regex("(?:^|[^a-z])demo(?:$|[^a-z])|小样", RegexOption.IGNORE_CASE),
        "8d" to Regex("(?:^|[^a-z0-9])8d(?:$|[^a-z0-9])|环绕版?", RegexOption.IGNORE_CASE),
        "vocal" to Regex("女声版?|男声版?|女生版?|男生版?|童声版?|合唱版?|人声版?", RegexOption.IGNORE_CASE),
        "language" to Regex("粤语版?|国语版?|日语版?|英文版?|韩语版?|中文版?", RegexOption.IGNORE_CASE),
        "remaster" to Regex("重制版?|修复版?|高清版?|高音质版?|无损版?", RegexOption.IGNORE_CASE),
    )
    private val hardTags = setOf("dj", "remix", "cover", "live", "accompaniment", "instrumental", "speed", "clip")

    // 常见日文新字体/繁简字归一，避免「米津玄師」匹配不到「米津玄师」
    private val tradMap = mapOf(
        '師' to '师', '樂' to '乐', '樂' to '乐', '聲' to '声', '學' to '学', '園' to '园', '愛' to '爱',
        '國' to '国', '語' to '语', '島' to '岛', '鈴' to '铃', '優' to '优', '櫻' to '樱', '龍' to '龙',
        '澤' to '泽', '織' to '织', '團' to '团', '髙' to '高', '広' to '广', '徳' to '德', '斎' to '斋',
        '瀧' to '泷', '桜' to '樱', '凜' to '凛', '鷹' to '鹰', '鳥' to '鸟', '風' to '风', '雲' to '云',
        '電' to '电', '車' to '车', '馬' to '马', '門' to '门', '開' to '开', '關' to '关', '東' to '东',
        '來' to '来', '時' to '时', '間' to '间', '見' to '见', '長' to '长', '歌' to '歌',
    )

    fun decodeLoose(v: String): String = java.text.Normalizer.normalize(v, java.text.Normalizer.Form.NFKC)
        .replace("&amp;", "&", true).replace("&quot;", "\"", true).replace("&#39;", "'").replace("&apos;", "'", true)
        .replace("&lt;", "<", true).replace("&gt;", ">", true).replace("&nbsp;", " ")

    private fun tradNorm(s: String): String = s.map { tradMap[it] ?: it }.joinToString("")

    fun normalizeMatchText(v: String): String = tradNorm(decodeLoose(v).lowercase())
        .replace(Regex("[\\s\\-_/\\\\|｜·•.,，。!！?？'\"“”‘’`~～@#%^&*+=:：;；()（）\\[\\]【】《》<>〈〉「」『』、]"), "")

    private fun canonicalTags(s: String): List<String> = versionPatterns.filter { it.second.containsMatchIn(s) }.map { it.first }

    private fun looksLikeVersionSegment(s: String): Boolean {
        val t = decodeLoose(s).trim()
        return t.isNotEmpty() && t.length <= 36 && canonicalTags(t).isNotEmpty()
    }

    class SplitTitle(val core: String, val coreNorm: String, val tags: Set<String>, val extras: List<String>)

    fun splitTitleSuffixes(rawTitle: String): SplitTitle {
        var text = decodeLoose(rawTitle).trim()
        val tags = LinkedHashSet<String>()
        val extras = mutableListOf<String>()
        val bracketRe = Regex("[（(【\\[{]([^（）()【】\\[\\]{}]{1,40})[）)】\\]}]")
        val matches = bracketRe.findAll(text).toList()
        for (m in matches) {
            val inner = m.groupValues[1].trim()
            if (Regex("^(?:feat\\.?|ft\\.?|with)\\s+", RegexOption.IGNORE_CASE).containsMatchIn(inner)) {
                extras.add(inner.replace(Regex("^(?:feat\\.?|ft\\.?|with)\\s+", RegexOption.IGNORE_CASE), "").trim())
            } else if (looksLikeVersionSegment(inner)) {
                tags.addAll(canonicalTags(inner))
            }
            text = text.replace(m.value, " ")
        }
        val parts = text.split(Regex("\\s*[-–—]\\s*")).map { it.trim() }.filter { it.isNotEmpty() }.toMutableList()
        while (parts.size > 1 && looksLikeVersionSegment(parts.last())) {
            val tail = parts.removeAt(parts.size - 1)
            tags.addAll(canonicalTags(tail))
        }
        var core = parts.joinToString(" - ").replace(Regex("\\s+"), " ").trim()
        if (core.isEmpty()) core = decodeLoose(rawTitle).trim()
        core = core.replace(Regex("[（(【\\[{]\\s*[）)】\\]}]"), " ")
            .replace(Regex("^[\\s\\-–—|｜·•/]+|[\\s\\-–—|｜·•/]+$"), "").replace(Regex("\\s+"), " ").trim()
        return SplitTitle(core, normalizeMatchText(core), tags, extras)
    }

    fun splitArtists(raw: String): List<String> {
        var text = decodeLoose(raw).trim()
        if (text.isEmpty()) return emptyList()
        text = text.replace(Regex("[（(【\\[{]\\s*(?:feat\\.?|ft\\.?|with)\\s+([^）)】\\]}]+)[）)】\\]}]", RegexOption.IGNORE_CASE)) { it.groupValues[1] + " " }
        if (!Regex("[/／、,，;；&＆+×]|\\bfeat\\.?\\b|\\bft\\.?\\b|\\bwith\\b|\\bx\\b", RegexOption.IGNORE_CASE).containsMatchIn(text)) {
            val whole = text.replace(Regex("\\s+"), " ").trim()
            return if (whole.isNotEmpty()) listOf(whole) else emptyList()
        }
        return text.split(Regex("\\s*(?:/|／|、|,|，|;|；|&|＆|\\+|×|\\bx\\b|\\bfeat\\.?\\b|\\bft\\.?\\b|\\bwith\\b)\\s*", RegexOption.IGNORE_CASE))
            .map { it.trim() }.filter { it.isNotEmpty() }
    }

    private fun artistTokens(raw: String, extra: List<String>): List<String> {
        val out = mutableListOf<String>()
        fun push(v: String) {
            val t = v.trim()
            if (t.isEmpty() || Regex("^(未知|未知歌手|未知艺人|未知艺术家|unknown|various artists?|群星|网络歌手|未知 up 主)$", RegexOption.IGNORE_CASE).matches(t)) return
            val n = normalizeMatchText(t)
            if (n.isNotEmpty() && out.none { normalizeMatchText(it) == n }) out.add(t)
        }
        for (a in splitArtists(raw)) push(a)
        for (e in extra) for (p in splitArtists(e)) push(p)
        return out
    }

    private fun bigramDice(a: String, b: String): Double {
        if (a.isEmpty() || b.isEmpty()) return 0.0
        if (a == b) return 1.0
        if (a.length < 2 || b.length < 2) return 0.0
        val ga = HashMap<String, Int>()
        for (i in 0 until a.length - 1) ga[a.substring(i, i + 2)] = (ga[a.substring(i, i + 2)] ?: 0) + 1
        var inter = 0
        for (i in 0 until b.length - 1) {
            val g = b.substring(i, i + 2)
            val n = ga[g] ?: 0
            if (n > 0) { inter++; ga[g] = n - 1 }
        }
        return 2.0 * inter / (a.length - 1 + b.length - 1)
    }

    private fun scoreArtist(targetArtists: List<String>, candArtists: List<String>): Int {
        if (targetArtists.isEmpty() && candArtists.isEmpty()) return 13
        if (targetArtists.isEmpty() || candArtists.isEmpty()) return 5
        val tn = targetArtists.map { normalizeMatchText(it) }.filter { it.isNotEmpty() }.toSet()
        val cn = candArtists.map { normalizeMatchText(it) }.filter { it.isNotEmpty() }.distinct()
        if (tn.isEmpty() || cn.isEmpty()) return 5
        val overlap = tn.count { it in cn }
        if (overlap == tn.size && overlap == cn.size) return 26
        if (cn.first() in tn && overlap >= minOf(tn.size, 2)) return 22
        val union = (tn + cn).toSet().size
        val jaccard = overlap.toDouble() / maxOf(1, union)
        if (overlap > 0) return Math.round(6.0 + jaccard * 16.0 + if (cn.first() in tn) 3.0 else 0.0).toInt()
        var weak = 0.0
        for (a in tn) for (b in cn) {
            if ((a.length >= 3 && b.contains(a)) || (b.length >= 3 && a.contains(b))) {
                weak = maxOf(weak, minOf(a.length, b.length).toDouble() / maxOf(a.length, b.length))
            }
        }
        if (weak > 0) return Math.round(weak * 8).toInt()
        return 0
    }

    /** candidate 与 target 的 durationMs 单位毫秒；artistHintInText 用于 B站视频标题里含歌手名的场景 */
    fun score(candidateTitle: String, candidateArtist: String, candidateDurationMs: Long, candidateAlbum: String,
              targetTitle: String, targetArtist: String, targetDurationMs: Long, targetAlbum: String = "",
              candidateArtistBonusArtist: String = "", artistSearchText: String = candidateTitle): Double {
        val candT = splitTitleSuffixes(candidateTitle)
        val tgtT = splitTitleSuffixes(targetTitle)
        val sim = if (candT.coreNorm == tgtT.coreNorm) 1.0
            else if (candT.coreNorm.length < 2 || tgtT.coreNorm.length < 2) 0.0
            else bigramDice(candT.coreNorm, tgtT.coreNorm)
        val titleScore = Math.round(50.0 * Math.pow(sim, 1.25) * 100.0) / 100.0

        val normSearch = normalizeMatchText(artistSearchText)
        val effCandArtist = if (candidateArtistBonusArtist.isNotBlank() &&
            splitArtists(candidateArtistBonusArtist).any { normalizeMatchText(it).length >= 2 && normSearch.contains(normalizeMatchText(it)) }
        ) candidateArtistBonusArtist else candidateArtist

        val candArtists = artistTokens(effCandArtist, candT.extras)
        val tgtArtists = artistTokens(targetArtist, tgtT.extras)
        val artistScore = scoreArtist(tgtArtists, candArtists)

        var durationScore = 7
        if (targetDurationMs > 0 && candidateDurationMs > 0) {
            val diffSec = kotlin.math.abs(targetDurationMs - candidateDurationMs) / 1000.0
            durationScore = when {
                diffSec <= 3 -> 14; diffSec <= 6 -> 10; diffSec <= 12 -> 4; else -> 0
            }
        } else durationScore = 5

        var versionScore = 8
        val extraTags = candT.tags.filter { it !in tgtT.tags }
        val matchedTags = candT.tags.filter { it in tgtT.tags }
        val missingTags = tgtT.tags.filter { it !in candT.tags }
        if (extraTags.isNotEmpty()) {
            val hard = extraTags.count { it in hardTags }
            val soft = extraTags.size - hard
            versionScore -= minOf(55, hard * 40 + soft * 22)
        } else if (missingTags.isNotEmpty()) versionScore -= 10 + minOf(10, missingTags.size * 4)
        else if (matchedTags.isNotEmpty()) versionScore += 6

        val albumBonus = if (targetAlbum.isNotBlank() && candidateAlbum.isNotBlank() && normalizeMatchText(targetAlbum) == normalizeMatchText(candidateAlbum)) 4 else 0
        var s = titleScore + artistScore + durationScore + versionScore + albumBonus
        if (sim < 0.35) s = minOf(s, 28.0)
        if (tgtArtists.isNotEmpty() && candArtists.isNotEmpty() && artistScore == 0) s = minOf(s, 68.0)
        if (extraTags.any { it in hardTags }) s = minOf(s, 58.0)
        return maxOf(0.0, minOf(100.0, Math.round(s * 10.0) / 10.0))
    }
}
