package music.fairy

import music.fairy.domain.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class DomainTests {
    @Test fun queueInsertNextDedupsAndWorksWhileOtherPlaylistPlaying() {
        val a = Track("1", "netease", "A", "x")
        val b = Track("2", "netease", "B", "x")
        val c = Track("3", "netease", "C", "x")
        val q = PlayQueue(listOf(a, b, c), 0)
        val q2 = q.insertNext(c)
        assertEquals(listOf("1", "3", "2"), q2.tracks.map { it.id })
        assertEquals(0, q2.index)
        val q3 = q2.insertNext(Track("4", "qq", "D", "x"))
        assertEquals(listOf("1", "4", "3", "2"), q3.tracks.map { it.id })
        assertEquals("4", q3.next(auto = false).current?.id)
    }

    @Test fun playModesAndShuffleNeverStuck() {
        val a = Track("1", "netease", "A", "x")
        val b = Track("2", "netease", "B", "x")
        val single = PlayQueue(listOf(a, b), 1, PlayMode.SINGLE)
        assertEquals(1, single.nextIndex(auto = true))
        val loop = PlayQueue(listOf(a, b), 1, PlayMode.LOOP)
        assertEquals(0, loop.nextIndex(auto = true))
        val seq = PlayQueue(listOf(a, b), 1, PlayMode.SEQUENCE)
        assertEquals(-1, seq.nextIndex(auto = false))
        assertEquals(0, seq.nextIndex(auto = true))
    }

    @Test fun lyricMultiTagTranslationAndBinarySearch() {
        val lrc = "[00:01.00]第一句\n[00:05.50][00:10.00]重复句\n[00:15.123]最后一句"
        val tlrc = "[00:01.05]First\n[00:05.50]Repeat"
        val lines = LyricClock.parse(lrc, tlrc)
        assertEquals(4, lines.size)
        assertEquals("First", lines[0].trans)
        assertEquals("Repeat", lines[1].trans)
        assertEquals(0, LyricClock.indexAt(lines, 2000))
        assertEquals(2, LyricClock.indexAt(lines, 10000))
        assertEquals(-1, LyricClock.indexAt(lines, 500))
        assertEquals(15123L, lines[3].timeMs)
    }

    @Test fun backoffFullJitterBounded() {
        for (a in 0..15) {
            val cap = minOf(30000L, 1000L * (1L shl a.coerceAtMost(12)))
            repeat(50) {
                val d = Backoff.fullJitterDelay(a, random = { Math.random() })
                assertTrue(d >= 0L && d <= cap)
            }
        }
    }

    @Test fun roomReducerEpochAndRevGating() {
        val base = TogetherRoomState(roomCode = "ABC123")
        val w = JSONObject("""{"t":"welcome","v":2,"epoch":100,"state":{"rev":10,"playing":true,"position":12.0,"duration":200,"song":{"id":"9","platform":"netease","title":"S","artist":"A","duration":200}},"queue":{"rev":2,"songs":[{"id":"9","platform":"netease","title":"S","artist":"A"}]}}""")
        val r1 = RoomReducer.reduce(base, w, 1000000L)
        assertTrue(r1.state.connected)
        assertEquals(100L, r1.state.epoch)
        assertEquals(10L, r1.state.rev)
        val stale = JSONObject("""{"t":"state","state":{"epoch":99,"rev":999,"playing":false,"position":50,"duration":200}}""")
        assertTrue(RoomReducer.reduce(r1.state, stale, 1000500L).ignored)
        val oldRev = JSONObject("""{"t":"state","state":{"epoch":100,"rev":5,"playing":false,"position":50,"duration":200}}""")
        assertTrue(RoomReducer.reduce(r1.state, oldRev, 1000600L).ignored)
        assertEquals(12500L, r1.state.estimatedPositionMs(1000500L))
        val newHost = JSONObject("""{"t":"state","state":{"epoch":101,"rev":1,"playing":false,"position":0,"duration":200}}""")
        assertFalse(RoomReducer.reduce(r1.state, newHost, 1001000L).ignored)
    }
}
