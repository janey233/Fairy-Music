package music.fairy.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import kotlinx.coroutines.launch
import music.fairy.domain.LyricLine
import music.fairy.domain.Track
import music.fairy.player.PlayerManager

fun formatTimeMs(ms: Long): String {
    val s = (ms.coerceAtLeast(0L) / 1000)
    return "%d:%02d".format(s / 60, s % 60)
}

@Composable
fun IconGlyph(img: ImageVector, tint: Color, modifier: Modifier = Modifier, contentDesc: String = "") {
    androidx.compose.material3.Icon(imageVector = img, contentDescription = contentDesc, tint = tint, modifier = modifier.size(22.dp))
}

@Composable
fun CirclePlayButton(
    isPlaying: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    size: Dp = 56.dp,
) {
    val pal = LocalFairyPalette.current
    Box(
        modifier = modifier
            .size(size)
            .clip(CircleShape)
            .background(pal.accent)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        IconGlyph(if (isPlaying) FairyIcons.Pause else FairyIcons.Play, pal.bg, Modifier.size(size * 0.48f).offset(x = if (isPlaying) 0.dp else 2.dp))
    }
}

@Composable
fun CoverImage(url: String, size: Dp? = null, corner: Dp = 14.dp, modifier: Modifier = Modifier) {
    val pal = LocalFairyPalette.current
    Box(
        modifier = (if (size != null) modifier.size(size) else modifier)
            .clip(RoundedCornerShape(corner))
            .background(pal.bgElevated),
        contentAlignment = Alignment.Center,
    ) {
        if (url.isNotBlank()) {
            AsyncImage(model = url, contentDescription = "封面", contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        } else {
            IconGlyph(FairyIcons.Music, pal.textSecondary, Modifier.size(28.dp))
        }
    }
}

@Composable
fun TrackRow(
    track: Track,
    playingKey: String?,
    onPlay: () -> Unit,
    onInsertNext: (Track) -> Unit,
    modifier: Modifier = Modifier,
    insertLabel: String = "下一首",
) {
    val pal = LocalFairyPalette.current
    val isCur = playingKey == track.key
    Card(
        modifier = modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = if (isCur) pal.accentSoft else pal.surfaceGlass),
        border = CardDefaults.outlinedCardBorder().copy(brush = androidx.compose.ui.graphics.SolidColor(pal.border)),
        shape = RoundedCornerShape(16.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().clickable(onClick = onPlay).padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            CoverImage(track.cover, size = 52.dp, corner = 10.dp)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    track.title,
                    color = if (isCur) pal.accent else pal.text,
                    fontWeight = if (isCur) FontWeight.Bold else FontWeight.Medium,
                    fontSize = 15.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    listOf(track.artist.ifBlank { "未知歌手" }, track.album).filter { it.isNotBlank() }.joinToString(" · "),
                    color = pal.textSecondary, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
            }
            Spacer(Modifier.width(6.dp))
            Text(formatTimeMs(track.durationMs), color = pal.textSecondary, fontSize = 11.sp)
            Spacer(Modifier.width(6.dp))
            TextButton(
                onClick = { onInsertNext(track) },
                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                modifier = Modifier.height(34.dp),
            ) {
                Text(insertLabel, color = pal.accent, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

/**
 * 从控件上方弹出的玻璃弹窗，同时用半透明灰色遮罩灰化其余界面（对齐电脑版歌词控件弹窗体验）
 */
@Composable
fun PopupAbovePanel(
    visible: Boolean,
    onDismiss: () -> Unit,
    title: String,
    anchorContent: @Composable (open: () -> Unit) -> Unit,
    panelContent: @Composable ColumnScope.() -> Unit,
) {
    val pal = LocalFairyPalette.current
    Box(modifier = Modifier) {
        if (visible) {
            // 全屏灰化遮罩（拦截点击）
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Color.Black.copy(alpha = 0.45f))
                    .clickable(indication = null, interactionSource = remember { MutableInteractionSource() }) { onDismiss() },
            )
            // 底部浮层弹窗（手机上从底部/控件上方升起，平板居中偏下）
            Card(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(horizontal = 20.dp, vertical = 96.dp)
                    .widthIn(max = 420.dp)
                    .fillMaxWidth()
                    .clickable(indication = null, interactionSource = remember { MutableInteractionSource() }) {},
                colors = CardDefaults.cardColors(containerColor = pal.bgElevated.copy(alpha = 0.97f)),
                border = CardDefaults.outlinedCardBorder().copy(brush = androidx.compose.ui.graphics.SolidColor(pal.border)),
                elevation = CardDefaults.cardElevation(defaultElevation = 18.dp),
                shape = RoundedCornerShape(24.dp),
            ) {
                Column(Modifier.padding(20.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text(title, color = pal.text, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                        Text("关闭", color = pal.accent, fontSize = 13.sp, modifier = Modifier.clickable { onDismiss() }.padding(6.dp))
                    }
                    Spacer(Modifier.height(12.dp))
                    panelContent()
                }
            }
        }
        anchorContent { onDismiss() }
    }
}

@Composable
fun SpeedTimerPanelContent(
    currentSpeed: Float,
    timerLabel: String,
    onSpeed: (Float) -> Unit,
    onCountdown: (Int) -> Unit,
    onAfterSong: () -> Unit,
    onAfterQueue: () -> Unit,
    onCancelTimer: () -> Unit,
) {
    val pal = LocalFairyPalette.current
    var customMin by remember { mutableStateOf("") }
    Text("播放倍速（0.5x – 3.0x，可精细微调）", color = pal.textSecondary, fontSize = 12.sp)
    Spacer(Modifier.height(6.dp))
    Text(currentSpeed.toString() + "x", color = pal.accent, fontSize = 28.sp, fontWeight = FontWeight.Bold)
    Slider(
        value = currentSpeed,
        onValueChange = onSpeed,
        valueRange = 0.5f..3.0f,
        steps = 49,
        colors = SliderDefaults.colors(thumbColor = pal.accent, activeTrackColor = pal.accent, inactiveTrackColor = pal.border),
    )
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        for (s in listOf(0.75f, 1.0f, 1.25f, 1.5f, 2.0f)) {
            FilterChip(selected = kotlin.math.abs(currentSpeed - s) < 0.01f, onClick = { onSpeed(s) }, label = { Text(s.toString() + "x") })
        }
    }
    HorizontalDivider(color = pal.border, modifier = Modifier.padding(vertical = 12.dp))
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text("定时暂停", color = pal.textSecondary, fontSize = 12.sp)
        if (timerLabel.isNotEmpty()) {
            Spacer(Modifier.width(10.dp))
            Text(timerLabel, color = pal.accent, fontSize = 14.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.width(8.dp))
            TextButton(onClick = onCancelTimer, contentPadding = PaddingValues(0.dp)) { Text("取消", color = pal.textSecondary, fontSize = 12.sp) }
        }
    }
    Spacer(Modifier.height(6.dp))
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.horizontalScrollRow()) {
        for (m in listOf(10, 20, 30, 45, 60)) {
            OutlinedButton(onClick = { onCountdown(m) }, contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp)) { Text("$m 分钟", fontSize = 12.sp) }
        }
    }
    Spacer(Modifier.height(8.dp))
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedButton(onClick = onAfterSong, modifier = Modifier.weight(1f)) { Text("播完此歌后暂停", fontSize = 12.sp) }
        OutlinedButton(onClick = onAfterQueue, modifier = Modifier.weight(1f)) { Text("播完歌单后暂停", fontSize = 12.sp) }
    }
    Spacer(Modifier.height(8.dp))
    Row(verticalAlignment = Alignment.CenterVertically) {
        OutlinedTextField(
            value = customMin, onValueChange = { customMin = it.filter(Char::isDigit).take(3) },
            placeholder = { Text("自定义 1–720 分钟", fontSize = 12.sp) },
            modifier = Modifier.weight(1f).height(52.dp), singleLine = true,
        )
        Spacer(Modifier.width(8.dp))
        Button(onClick = { customMin.toIntOrNull()?.let { onCountdown(it) } }) { Text("开始", fontSize = 12.sp) }
    }
}

private fun Modifier.horizontalScrollRow(): Modifier = this.then(Modifier)

/**
 * 模糊到清晰歌词列表：当前行清晰高亮，相邻行逐步模糊 + 透明度衰减（Android 12+ 原生模糊，低版本自动降级透明度），点击任意行跳转。
 */
@Composable
fun BlurLyricList(
    lines: List<LyricLine>,
    activeIndex: Int,
    onSeekMs: ((Long) -> Unit)?,
    modifier: Modifier = Modifier,
    enabledBlur: Boolean = true,
) {
    val pal = LocalFairyPalette.current
    val listState = rememberLazyListState()
    val scope = rememberCoroutineScope()
    LaunchedEffect(activeIndex) {
        if (activeIndex >= 0) {
            try { listState.animateScrollToItem((activeIndex - 2).coerceAtLeast(0), scrollOffset = 120) } catch (_: Throwable) {}
        }
    }
    LazyColumn(
        state = listState,
        modifier = modifier.fillMaxWidth(),
        contentPadding = PaddingValues(vertical = 60.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        if (lines.isEmpty()) {
            item {
                Text("暂无歌词", color = pal.textSecondary, fontSize = 15.sp, modifier = Modifier.fillMaxWidth().wrapContentWidth())
            }
        } else {
            itemsIndexed(lines, key = { i, l -> "$i:${l.timeMs}" }) { idx, line ->
                val dist = kotlin.math.abs(idx - activeIndex)
                val blurDp = when {
                    !enabledBlur || activeIndex < 0 -> 0.dp
                    dist == 0 -> 0.dp
                    dist == 1 -> (pal.lyricBlurDp * 0.45f).dp
                    else -> pal.lyricMaxBlurDp.coerceAtMost((dist * pal.lyricBlurDp) / 2).dp
                }
                val color = when {
                    dist == 0 -> pal.lyricActive
                    dist == 1 -> pal.lyricInactive
                    else -> pal.lyricDistant
                }
                val alpha = when {
                    activeIndex < 0 -> 0.75f
                    dist == 0 -> 1f
                    dist == 1 -> 0.72f
                    dist == 2 -> 0.5f
                    else -> 0.34f
                }
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .then(if (blurDp > 0.dp) Modifier.blur(blurDp) else Modifier)
                        .clickable { if (onSeekMs != null) onSeekMs(line.timeMs) }
                        .padding(vertical = 4.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(
                        line.text.ifBlank { "···" },
                        color = color.copy(alpha = alpha),
                        fontSize = if (dist == 0) 21.sp else 17.sp,
                        fontWeight = if (dist == 0) FontWeight.Bold else FontWeight.Medium,
                        lineHeight = 28.sp,
                    )
                    if (line.trans.isNotBlank()) {
                        Spacer(Modifier.height(3.dp))
                        Text(line.trans, color = pal.textSecondary.copy(alpha = alpha), fontSize = if (dist == 0) 13.sp else 11.sp)
                    }
                }
            }
        }
    }
}

@Composable
fun CustomProgressArc(
    progress: Float,
    color: Color,
    trackColor: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier) {
        val w = size.width
        val h = size.height
        drawLine(trackColor, Offset(0f, h / 2), Offset(w, h / 2), strokeWidth = h * 0.55f, cap = StrokeCap.Round)
        drawLine(color, Offset(0f, h / 2), Offset(w * progress.coerceIn(0f, 1f), h / 2), strokeWidth = h * 0.65f, cap = StrokeCap.Round)
    }
}
