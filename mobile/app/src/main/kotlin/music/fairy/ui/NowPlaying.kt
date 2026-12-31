package music.fairy.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import music.fairy.FairyContainer
import music.fairy.domain.PlayMode

/**
 * 全屏播放页：
 * - Compact 手机：单栏全屏（封面/歌词模糊/列表切换 + 完整控制）
 * - Medium / Expanded 平板：居中双栏卡片（左封面与控制，右多段模糊歌词），点击外部遮罩关闭
 * 所有弹窗统一挂在根 Box 顶层，从控件上方弹出并用半透明遮罩灰化其余界面。
 */
@Composable
fun NowPlayingScreen(c: FairyContainer, expandedTablet: Boolean, mediumTablet: Boolean, onClose: () -> Unit) {
    val pal = LocalFairyPalette.current
    val queue by c.player.queue.collectAsState()
    val lyrics by c.player.lyrics.collectAsState()
    val lyricIdx by c.player.lyricIndex.collectAsState()
    val loading by c.player.loading.collectAsState()
    val cur = queue.current

    var pageTab by remember { mutableIntStateOf(0) } // 0 封面 1 歌词 2 列表
    // modal: 0 无, 1 倍速+定时, 2 仅倍速, 3 仅定时, 4 播放队列
    var modal by remember { mutableIntStateOf(0) }

    BackHandler(enabled = true) {
        if (modal != 0) modal = 0 else onClose()
    }

    val content: @Composable ColumnScope.() -> Unit = {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = onClose) { IconGlyph(FairyIcons.ChevronDown, pal.text) }
            Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(if (cur != null) "正在播放" else "Fairy Music 播放页", color = pal.textSecondary, fontSize = 12.sp)
                Text(cur?.album?.ifBlank { "本地播放列表" } ?: "本地播放列表", color = pal.text, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            TextButton(onClick = { modal = 1 }) { Text("倍速/定时", color = pal.accent, fontSize = 12.sp) }
        }

        if (expandedTablet || mediumTablet) {
            Row(Modifier.fillMaxWidth().weight(1f), horizontalArrangement = Arrangement.spacedBy(24.dp)) {
                Column(Modifier.weight(1f).fillMaxHeight(), verticalArrangement = Arrangement.SpaceBetween) {
                    Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                        CoverImage(cur?.cover ?: "", corner = 26.dp, modifier = Modifier.fillMaxWidth(0.88f).aspectRatio(1f))
                    }
                    Spacer(Modifier.height(12.dp))
                    TrackHeaderAndControls(c, onOpenModal = { modal = it }, onOpenQueue = { modal = 4 })
                }
                Column(Modifier.weight(1f).fillMaxHeight()) {
                    Text("歌词同步（点击歌词跳转，远景渐模糊）", color = pal.textSecondary, fontSize = 12.sp, modifier = Modifier.align(Alignment.CenterHorizontally).padding(8.dp))
                    BlurLyricList(lines = lyrics, activeIndex = lyricIdx, onSeekMs = { c.player.seekTo(it) }, modifier = Modifier.weight(1f))
                }
            }
        } else {
            Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
                when (pageTab) {
                    0 -> CoverImage(cur?.cover ?: "", corner = 28.dp, modifier = Modifier.fillMaxWidth(0.84f).aspectRatio(1f))
                    1 -> BlurLyricList(lines = lyrics, activeIndex = lyricIdx, onSeekMs = { c.player.seekTo(it) })
                    2 -> QueueListContent(c)
                }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                FilterChip(selected = pageTab == 0, onClick = { pageTab = 0 }, label = { Text("封面", fontSize = 12.sp) })
                FilterChip(selected = pageTab == 1, onClick = { pageTab = 1 }, label = { Text("歌词", fontSize = 12.sp) })
                FilterChip(selected = pageTab == 2, onClick = { pageTab = 2 }, label = { Text("列表(${queue.tracks.size})", fontSize = 12.sp) })
                if (loading) Text("  加载中…", color = pal.accent, fontSize = 11.sp, modifier = Modifier.align(Alignment.CenterVertically))
            }
            Spacer(Modifier.height(6.dp))
            TrackHeaderAndControls(c, onOpenModal = { modal = it }, onOpenQueue = { modal = 4 })
        }
    }

    Box(Modifier.fillMaxSize()) {
        if (expandedTablet || mediumTablet) {
            Box(
                modifier = Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.45f)).clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { onClose() },
                contentAlignment = Alignment.Center,
            ) {
                Card(
                    modifier = Modifier
                        .widthIn(max = if (expandedTablet) 980.dp else 660.dp)
                        .fillMaxWidth(0.9f)
                        .fillMaxHeight(0.9f)
                        .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {},
                    colors = CardDefaults.cardColors(containerColor = pal.bg),
                    shape = RoundedCornerShape(28.dp),
                    elevation = CardDefaults.cardElevation(defaultElevation = 24.dp),
                ) {
                    Column(Modifier.fillMaxSize().background(watercolorBackground(pal, pal.accent, true)).padding(horizontal = 22.dp, vertical = 12.dp)) { content() }
                }
            }
        } else {
            Column(Modifier.fillMaxSize().background(watercolorBackground(pal, pal.accent, true)).padding(horizontal = 18.dp, vertical = 10.dp)) { content() }
        }

        if (modal in 1..3) {
            SpeedTimerDialogOverlay(
                c = c,
                initialOnlySpeed = modal == 2,
                initialOnlyTimer = modal == 3,
                onDismiss = { modal = 0 },
            )
        }
        if (modal == 4) {
            Box(
                Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.45f)).clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { modal = 0 },
                contentAlignment = Alignment.BottomCenter,
            ) {
                Card(
                    modifier = Modifier.fillMaxWidth().fillMaxHeight(0.72f).clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {},
                    colors = CardDefaults.cardColors(containerColor = pal.bgElevated),
                    shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
                ) {
                    Column(Modifier.fillMaxSize()) {
                        Row(Modifier.fillMaxWidth().padding(16.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Text("当前播放队列", color = pal.text, fontWeight = FontWeight.Bold)
                            TextButton(onClick = { modal = 0 }) { Text("关闭", color = pal.accent) }
                        }
                        Box(Modifier.weight(1f)) { QueueListContent(c) }
                    }
                }
            }
        }
    }
}

@Composable
private fun ColumnScope.TrackHeaderAndControls(c: FairyContainer, onOpenModal: (Int) -> Unit, onOpenQueue: () -> Unit) {
    val pal = LocalFairyPalette.current
    val queue by c.player.queue.collectAsState()
    val playing by c.player.isPlaying.collectAsState()
    val pos by c.player.positionMs.collectAsState()
    val dur by c.player.durationMs.collectAsState()
    val speed by c.player.speed.collectAsState()
    val timerLabel by c.player.timerLabel.collectAsState()
    val fav by c.player.favorites.collectAsState()
    val cur = queue.current
    val isFav = fav.any { it.key == cur?.key }

    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(cur?.title ?: "暂无歌曲", color = pal.text, fontWeight = FontWeight.Bold, fontSize = 20.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(cur?.artist ?: "去搜索或加入一起听", color = pal.textSecondary, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        TextButton(onClick = { if (cur != null) c.scope.launch { c.player.toggleFavorite(cur) } }) {
            Text(if (isFav) "♥ 已收藏" else "♡ 收藏", color = if (isFav) pal.accent else pal.textSecondary, fontSize = 13.sp)
        }
    }

    Spacer(Modifier.height(6.dp))
    Slider(
        value = pos.toFloat().coerceIn(0f, (dur.coerceAtLeast(1L)).toFloat()),
        onValueChange = { c.player.seekTo(it.toLong()) },
        valueRange = 0f..dur.coerceAtLeast(1L).toFloat(),
        colors = SliderDefaults.colors(thumbColor = pal.accent, activeTrackColor = pal.accent, inactiveTrackColor = pal.border),
    )
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        Text(formatTimeMs(pos), color = pal.textSecondary, fontSize = 11.sp)
        Text(formatTimeMs(dur), color = pal.textSecondary, fontSize = 11.sp)
    }

    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.CenterVertically) {
        TextButton(onClick = { c.player.cycleMode() }, contentPadding = PaddingValues(4.dp)) {
            Text(when (queue.mode) { PlayMode.SEQUENCE -> "顺序"; PlayMode.LOOP -> "循环"; PlayMode.SINGLE -> "单曲"; PlayMode.SHUFFLE -> "随机" }, color = pal.textSecondary, fontSize = 12.sp)
        }
        IconButton(onClick = { c.player.playPrev() }, modifier = Modifier.size(48.dp)) { IconGlyph(FairyIcons.Prev, pal.text) }
        CirclePlayButton(isPlaying = playing, onClick = { c.player.togglePlay() }, size = 64.dp)
        IconButton(onClick = { c.player.playNext(false) }, modifier = Modifier.size(48.dp)) { IconGlyph(FairyIcons.Next, pal.text) }
        TextButton(onClick = { onOpenModal(2) }, contentPadding = PaddingValues(4.dp)) { Text(if (speed == 1f) "1.0x" else "${speed}x", color = pal.accent, fontSize = 13.sp, fontWeight = FontWeight.Bold) }
    }

    Row(Modifier.fillMaxWidth().padding(top = 4.dp), horizontalArrangement = Arrangement.SpaceEvenly) {
        OutlinedButton(onClick = { onOpenModal(1) }, contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp)) { Text(if (timerLabel.isNotEmpty()) "定时 $timerLabel" else "倍速 · 定时", fontSize = 12.sp) }
        OutlinedButton(onClick = { onOpenModal(3) }, contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp)) { Text(if (timerLabel.isNotEmpty()) timerLabel else "定时", fontSize = 12.sp) }
        OutlinedButton(onClick = onOpenQueue, contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp)) { Text("队列(${queue.tracks.size})", fontSize = 12.sp) }
    }
}

@Composable
private fun QueueListContent(c: FairyContainer) {
    val queue by c.player.queue.collectAsState()
    LazyColumn(contentPadding = PaddingValues(bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        items(queue.tracks.withIndex().toList(), key = { it.value.key + "_" + it.index }) { (i, t) ->
            TrackRow(track = t, playingKey = queue.current?.key, onPlay = { c.player.playAt(i) }, onInsertNext = { c.player.insertNext(it) })
        }
    }
}

@Composable
private fun SpeedTimerDialogOverlay(c: FairyContainer, initialOnlySpeed: Boolean, initialOnlyTimer: Boolean, onDismiss: () -> Unit) {
    val pal = LocalFairyPalette.current
    val speed by c.player.speed.collectAsState()
    val timerLabel by c.player.timerLabel.collectAsState()
    // 从底部播放控制区上方弹出并灰化其余界面；空点击拦截防止穿透关闭
    Box(
        Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.45f)).clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { onDismiss() },
        contentAlignment = Alignment.BottomCenter,
    ) {
        Card(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 96.dp)
                .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {},
            colors = CardDefaults.cardColors(containerColor = pal.bgElevated), shape = RoundedCornerShape(26.dp),
            elevation = CardDefaults.cardElevation(defaultElevation = 20.dp),
        ) {
            Column(Modifier.padding(20.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text(if (initialOnlySpeed) "调整倍速" else if (initialOnlyTimer) "定时暂停" else "倍速与定时", color = pal.text, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                    TextButton(onClick = onDismiss) { Text("关闭", color = pal.accent) }
                }
                if (!initialOnlyTimer) {
                    Text("播放速度：${String.format(java.util.Locale.US, "%.2f", speed)}x", color = pal.accent, fontWeight = FontWeight.Bold)
                    Slider(value = speed, onValueChange = { c.player.setSpeed(it) }, valueRange = 0.5f..3.0f, steps = 49, colors = SliderDefaults.colors(thumbColor = pal.accent, activeTrackColor = pal.accent))
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        val chips = listOf(0.75f, 1.0f, 1.25f, 1.5f, 2.0f)
                        for (s in chips) {
                            FilterChip(selected = kotlin.math.abs(speed - s) < 0.01f, onClick = { c.player.setSpeed(s) }, label = { Text("${s}x", fontSize = 11.sp) }, modifier = Modifier.weight(1f))
                        }
                    }
                }
                if (!initialOnlySpeed) {
                    HorizontalDivider(color = pal.border, modifier = Modifier.padding(vertical = 6.dp))
                    Text(if (timerLabel.isNotEmpty()) "当前定时：$timerLabel" else "选择定时方式", color = pal.textSecondary, fontSize = 13.sp)
                    for (rowMins in listOf(listOf(5, 10, 20), listOf(30, 45, 60))) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            for (m in rowMins) {
                                OutlinedButton(onClick = { c.player.startCountdownTimer(m); onDismiss() }, modifier = Modifier.weight(1f), contentPadding = PaddingValues(horizontal = 6.dp, vertical = 4.dp)) { Text("${m}分钟", fontSize = 12.sp) }
                            }
                        }
                    }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(onClick = { c.player.setTimerAfterSong(); onDismiss() }, modifier = Modifier.weight(1f), contentPadding = PaddingValues(horizontal = 4.dp)) { Text("播完此歌后暂停", fontSize = 12.sp) }
                        OutlinedButton(onClick = { c.player.setTimerAfterQueue(); onDismiss() }, modifier = Modifier.weight(1f), contentPadding = PaddingValues(horizontal = 4.dp)) { Text("播完歌单后暂停", fontSize = 12.sp) }
                    }
                    if (timerLabel.isNotEmpty()) TextButton(onClick = { c.player.cancelTimer(); onDismiss() }) { Text("取消定时", color = pal.textSecondary, fontSize = 12.sp) }
                }
            }
        }
    }
}
