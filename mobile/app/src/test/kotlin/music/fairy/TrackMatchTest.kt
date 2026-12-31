package music.fairy

import music.fairy.domain.TrackMatch
import org.junit.Assert.assertTrue
import org.junit.Test

class TrackMatchTest {
    private fun score(title: String, artist: String, durMs: Long = 256000L, bonusArtist: String = "", searchText: String = title) =
        TrackMatch.score(title, artist, durMs, "", "Lemon", "米津玄師", 256000L, "",
            candidateArtistBonusArtist = bonusArtist, artistSearchText = searchText)

    @Test fun exactMatchScoresHigh() {
        assertTrue(score("Lemon", "米津玄師") >= 90.0)
        assertTrue(score("Lemon", "米津玄师") >= 90.0) // 简繁归一
    }

    @Test fun bilibiliBracketTitleWithArtistInRawTextPasses78() {
        val raw = "在百万豪装录音棚大声听 米津玄师 《 Lemon 》【Hi-res】"
        val s = score("Lemon", "JLRS-LeoFM", 259000L, bonusArtist = "米津玄師", searchText = "$raw JLRS-LeoFM")
        assertTrue("bili score=$s", s >= 78.0)
    }

    @Test fun hardVariantsRejected() {
        assertTrue(score("Lemon (钢琴版)", "Piano Nov", 100000L) < 78.0)
        assertTrue(score("Lemon (现场版)", "米津玄師") < 78.0)
        assertTrue(score("Lemon - DJ版", "米津玄師") < 78.0)
        assertTrue(score("Lemon (翻唱)", "某人") < 78.0)
    }
}
