package music.fairy

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import music.fairy.domain.PlayMode
import music.fairy.ui.*

@Composable
fun FairyAppRoot(c: FairyContainer) {
    val themeKey by c.themeKey.collectAsState()
    val watercolor by c.watercolor.collectAsState()
    val coverAccent by c.coverAccent.collectAsState()
    val pal = paletteByKey(themeKey)

    FairyAppTheme(palette = pal) {
        BoxWithConstraints(modifier = Modifier.fillMaxSize().background(watercolorBackground(pal, coverAccent ?: pal.accent, watercolor))) {
            val widthDp = maxWidth.value
            val expanded = widthDp >= 840f
            val medium = widthDp >= 600f && widthDp < 840f
            val columns = when { expanded -> 3; medium -> 2; else -> 1 }

            var tab by remember { mutableIntStateOf(0) }
            var showNowPlaying by remember { mutableStateOf(false) }
            val pendingLink by c.pendingDeepLink.collectAsState()
            var initialInvite by remember { mutableStateOf("") }
            val queue by c.player.queue.collectAsState()
            val playing by c.player.isPlaying.collectAsState()
            val pos by c.player.positionMs.collectAsState()
            val dur by c.player.durationMs.collectAsState()
            val speed by c.player.speed.collectAsState()
            val toastFlow = c.player.toast
            val snackbar = remember { SnackbarHostState() }

            LaunchedEffect(Unit) {
                toastFlow.collect { msg -> snackbar.showSnackbar(msg, duration = SnackbarDuration.Short) }
            }

            LaunchedEffect(pendingLink) {
                if (pendingLink.isNotBlank()) {
                    tab = 1
                    initialInvite = pendingLink
                    c.onDeepLink("")
                }
            }

            Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.statusBars)) {
                Column(Modifier.fillMaxSize()) {
                    Row(Modifier.weight(1f).fillMaxWidth()) {
                    if (medium || expanded) {
                        NavigationRail(
                            containerColor = pal.bgElevated,
                            modifier = Modifier.fillMaxHeight().width(if (expanded) 116.dp else 80.dp),
                        ) {
                            Spacer(Modifier.height(20.dp))
                            Text("Fairy", color = pal.accent, fontWeight = FontWeight.Bold, fontSize = if (expanded) 20.sp else 17.sp)
                            Spacer(Modifier.height(24.dp))
                            RailItem("音乐", tab == 0, pal.accent, pal.textSecondary) { tab = 0 }
                            RailItem("一起听", tab == 1, pal.accent, pal.textSecondary) { tab = 1 }
                            RailItem("我的", tab == 2, pal.accent, pal.textSecondary) { tab = 2 }
                            RailItem("设置", tab == 3, pal.accent, pal.textSecondary) { tab = 3 }
                        }
                    }

                    Column(Modifier.weight(1f).fillMaxHeight()) {
                        Box(Modifier.weight(1f).fillMaxWidth()) {
                            when (tab) {
                                0 -> MusicHomeScreen(c, columns)
                                1 -> TogetherScreen(c, columns, initialInvite = initialInvite)
                                2 -> MineScreen(c, columns)
                                3 -> SettingsScreen(c)
                            }
                            SnackbarHost(hostState = snackbar, modifier = Modifier.align(Alignment.BottomCenter).padding(12.dp)) { data ->
                                Card(colors = CardDefaults.cardColors(containerColor = pal.bgElevated), shape = RoundedCornerShape(14.dp)) {
                                    Text(data.visuals.message, color = pal.text, fontSize = 13.sp, modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp))
                                }
                            }
                        }
                        // 底部播放器条：手机简约，平板桌面式排版
                        MiniOrDesktopPlayerBar(
                            c = c,
                            desktopStyle = expanded || medium,
                            pal = pal,
                            onOpen = { showNowPlaying = true },
                        )
                    }
                    }

                    if (!medium && !expanded) {
                        Column(modifier = Modifier.fillMaxWidth().background(pal.bgElevated).windowInsetsPadding(WindowInsets.navigationBars)) {
                            HorizontalDivider(color = pal.border, thickness = 0.5.dp)
                            NavigationBar(containerColor = pal.bgElevated, tonalElevation = 0.dp, modifier = Modifier.fillMaxWidth().height(64.dp)) {
                                val items = listOf("音乐", "一起听", "我的", "设置")
                                val icons = listOf(FairyIcons.Music, FairyIcons.Headphones, FairyIcons.HeartLine, FairyIcons.Settings)
                                for ((i, label) in items.withIndex()) {
                                    NavigationBarItem(
                                        selected = tab == i,
                                        onClick = { tab = i },
                                        icon = { IconGlyph(icons[i], if (tab == i) pal.accent else pal.textSecondary) },
                                        label = { Text(label, fontSize = 11.sp, color = if (tab == i) pal.accent else pal.textSecondary) },
                                        colors = NavigationBarItemDefaults.colors(indicatorColor = pal.accentSoft),
                                    )
                                }
                            }
                        }
                    }
                }
            }

            if (showNowPlaying) {
                Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.statusBars)) {
                    NowPlayingScreen(c, expandedTablet = expanded, mediumTablet = medium, onClose = { showNowPlaying = false })
                }
            }
        }
    }
}

@Composable
private fun RailItem(text: String, selected: Boolean, accent: androidx.compose.ui.graphics.Color, secondary: androidx.compose.ui.graphics.Color, onClick: () -> Unit) {
    Box(
        modifier = Modifier.fillMaxWidth().padding(vertical = 5.dp, horizontal = 8.dp)
            .background(if (selected) LocalFairyPalette.current.accentSoft else androidx.compose.ui.graphics.Color.Transparent, RoundedCornerShape(14.dp))
            .clickable(onClick = onClick).padding(vertical = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, color = if (selected) accent else secondary, fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium, fontSize = 13.sp)
    }
}

@Composable
private fun MiniOrDesktopPlayerBar(c: FairyContainer, desktopStyle: Boolean, pal: FairyPalette, onOpen: () -> Unit) {
    val queue by c.player.queue.collectAsState()
    val playing by c.player.isPlaying.collectAsState()
    val pos by c.player.positionMs.collectAsState()
    val dur by c.player.durationMs.collectAsState()
    val cur = queue.current

    Surface(color = pal.bgElevated.copy(alpha = 0.94f), tonalElevation = 0.dp, modifier = Modifier.fillMaxWidth().clickable { onOpen() }) {
        Column {
            LinearProgressIndicator(
                progress = { (pos.toFloat() / dur.coerceAtLeast(1L).toFloat()).coerceIn(0f, 1f) },
                color = pal.accent, trackColor = pal.border,
                modifier = Modifier.fillMaxWidth().height(2.dp),
            )
            if (desktopStyle) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp).windowInsetsPadding(WindowInsets.navigationBars),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    CoverImage(cur?.cover ?: "", size = 52.dp, corner = 10.dp)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.width(220.dp)) {
                        Text(cur?.title ?: "尚未播放歌曲", color = pal.text, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(cur?.artist ?: "点击展开播放页", color = pal.textSecondary, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    Spacer(Modifier.width(16.dp))
                    Text(formatTimeMs(pos), color = pal.textSecondary, fontSize = 11.sp)
                    Slider(
                        value = pos.toFloat().coerceIn(0f, dur.coerceAtLeast(1L).toFloat()),
                        onValueChange = { c.player.seekTo(it.toLong()) },
                        valueRange = 0f..dur.coerceAtLeast(1L).toFloat(),
                        modifier = Modifier.weight(1f).padding(horizontal = 10.dp),
                        colors = SliderDefaults.colors(thumbColor = pal.accent, activeTrackColor = pal.accent),
                    )
                    Text(formatTimeMs(dur), color = pal.textSecondary, fontSize = 11.sp)
                    Spacer(Modifier.width(16.dp))
                    IconButton(onClick = { c.player.playPrev() }) { IconGlyph(FairyIcons.Prev, pal.text) }
                    CirclePlayButton(isPlaying = playing, onClick = { c.player.togglePlay() }, size = 44.dp)
                    IconButton(onClick = { c.player.playNext(false) }) { IconGlyph(FairyIcons.Next, pal.text) }
                    TextButton(onClick = { c.player.setSpeed(if (c.player.speed.value >= 2f) 1f else c.player.speed.value + 0.25f) }) {
                        Text(if (c.player.speed.value == 1f) "1.0x" else "${c.player.speed.value}x", color = pal.accent, fontSize = 12.sp)
                    }
                    IconButton(onClick = onOpen) { IconGlyph(FairyIcons.Queue, pal.textSecondary) }
                }
            } else {
                Row(
                    Modifier.fillMaxWidth().padding(start = 14.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    CoverImage(cur?.cover ?: "", size = 46.dp, corner = 10.dp)
                    Spacer(Modifier.width(10.dp))
                    Column(Modifier.weight(1f)) {
                        Text(cur?.title ?: "点击播放或搜索音乐", color = pal.text, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(cur?.artist ?: "Fairy Music", color = pal.textSecondary, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    IconButton(onClick = { c.player.togglePlay() }) { IconGlyph(if (playing) FairyIcons.Pause else FairyIcons.Play, pal.accent) }
                    IconButton(onClick = { c.player.playNext(false) }) { IconGlyph(FairyIcons.Next, pal.text) }
                }
            }
        }
    }
}
