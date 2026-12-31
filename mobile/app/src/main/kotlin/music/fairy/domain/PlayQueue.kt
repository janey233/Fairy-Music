package music.fairy.domain

data class PlayQueue(
    val tracks: List<Track> = emptyList(),
    val index: Int = -1,
    val mode: PlayMode = PlayMode.SEQUENCE,
) {
    val current: Track? get() = tracks.getOrNull(index)

    fun replaceAll(newTracks: List<Track>, startIndex: Int = 0): PlayQueue =
        PlayQueue(newTracks, if (newTracks.isEmpty()) -1 else startIndex.coerceIn(0, newTracks.lastIndex), mode)

    fun playNow(track: Track): PlayQueue {
        val exist = tracks.indexOfFirst { it.key == track.key }
        return if (exist >= 0) copy(index = exist)
        else {
            val list = tracks + track
            PlayQueue(list, list.lastIndex, mode)
        }
    }

    /** 插到下一首：去重原位置，不改变当前 index；在他人歌单下也能随时加歌 */
    fun insertNext(track: Track): PlayQueue {
        if (tracks.isEmpty()) return PlayQueue(listOf(track), 0, mode)
        val exist = tracks.indexOfFirst { it.key == track.key }
        if (exist >= 0) {
            val removed = tracks.toMutableList().apply { removeAt(exist) }
            val curIdx = if (exist < index) index - 1 else index
            val newIdx = (curIdx + 1).coerceIn(0, removed.size)
            removed.add(newIdx, track)
            return copy(tracks = removed, index = curIdx.coerceIn(0, removed.lastIndex))
        }
        val m = tracks.toMutableList().apply { add((index + 1).coerceIn(0, size), track) }
        return copy(tracks = m)
    }

    fun removeAt(i: Int): PlayQueue {
        if (i !in tracks.indices) return this
        val m = tracks.toMutableList().apply { removeAt(i) }
        val nextIdx = when {
            m.isEmpty() -> -1
            i < index -> index - 1
            i == index -> index.coerceAtMost(m.lastIndex)
            else -> index
        }
        return copy(tracks = m, index = nextIdx)
    }

    fun jumpTo(i: Int): PlayQueue = if (i in tracks.indices) copy(index = i) else this

    fun nextIndex(auto: Boolean, shuffleSeed: Int = 0): Int {
        if (tracks.isEmpty()) return -1
        if (auto && mode == PlayMode.SINGLE) return index.coerceAtLeast(0)
        if (mode == PlayMode.SHUFFLE) {
            if (tracks.size == 1) return 0
            val cur = index.coerceAtLeast(0)
            val r = Math.floorMod(shuffleSeed, tracks.size - 1)
            return if (r >= cur) r + 1 else r
        }
        if (index + 1 <= tracks.lastIndex) return index + 1
        return if (mode == PlayMode.LOOP || auto) 0 else -1
    }

    fun prevIndex(): Int {
        if (tracks.isEmpty()) return -1
        if (index - 1 >= 0) return index - 1
        return if (mode == PlayMode.LOOP) tracks.lastIndex else index
    }

    fun next(auto: Boolean, shuffleSeed: Int = 0): PlayQueue =
        nextIndex(auto, shuffleSeed).let { if (it < 0) copy(index = index.coerceAtLeast(0)) else copy(index = it) }

    fun prev(): PlayQueue = copy(index = prevIndex().coerceAtLeast(0))
}
