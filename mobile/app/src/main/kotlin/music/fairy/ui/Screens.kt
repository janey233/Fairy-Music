package music.fairy.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import music.fairy.FairyContainer
import music.fairy.domain.Track

@Composable
fun SectionTitle(text: String, subtitle: String = "") {
    val pal = LocalFairyPalette.current
    Column(modifier = Modifier.padding(bottom = 12.dp)) {
        Text(text, fontSize = 24.sp, fontWeight = FontWeight.Bold, color = pal.text)
        if (subtitle.isNotEmpty()) Text(subtitle, fontSize = 13.sp, color = pal.textSecondary, modifier = Modifier.padding(top = 4.dp))
    }
}

@Composable
fun MusicHomeScreen(c: FairyContainer, columns: Int, modifier: Modifier = Modifier) {
    val pal = LocalFairyPalette.current
    val scope = rememberCoroutineScope()
    var keyword by c.homeKeyword
    var platform by c.homePlatform
    val results = c.homeResults
    var searching by remember { mutableStateOf(false) }
    var errorMsg by remember { mutableStateOf("") }
    var page by remember { mutableIntStateOf(1) }
    val queue by c.player.queue.collectAsState()
    val current by c.player.isPlaying.collectAsState()
    val defaultPlat by c.defaultPlatform.collectAsState()

    LaunchedEffect(defaultPlat) { if (results.isEmpty()) platform = defaultPlat }

    fun doSearch(resetPage: Boolean = true) {
        if (keyword.isBlank()) return
        scope.launch {
            searching = true; errorMsg = ""
            if (resetPage) page = 1
            try {
                val list = c.providers.search(keyword.trim(), platform, if (resetPage) 1 else page)
                if (resetPage) { results.clear(); results.addAll(list) } else results.addAll(list)
                c.homeSearched.value = true
                if (list.isEmpty() && resetPage) errorMsg = "没有找到相关歌曲，换个关键词试试"
            } catch (e: Throwable) {
                errorMsg = "搜索失败：" + (e.message ?: "网络异常") + "（可切换其他音源平台重试）"
            } finally { searching = false }
        }
    }

    Column(modifier = modifier.fillMaxSize().padding(horizontal = 16.dp)) {
        Spacer(Modifier.height(12.dp))
        SectionTitle("Fairy Music", "电脑与手机/平板互联互通 · 随时把喜欢的歌插到下一首")
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = keyword, onValueChange = { keyword = it },
                modifier = Modifier.weight(1f),
                placeholder = { Text("搜索歌曲、歌手或专辑") },
                singleLine = true,
                shape = RoundedCornerShape(18.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedTextColor = pal.text, unfocusedTextColor = pal.text,
                    focusedContainerColor = pal.bgElevated, unfocusedContainerColor = pal.bgElevated,
                    focusedPlaceholderColor = pal.textSecondary, unfocusedPlaceholderColor = pal.textSecondary,
                    focusedBorderColor = pal.accent, unfocusedBorderColor = pal.border,
                ),
            )
            Spacer(Modifier.width(8.dp))
            Button(
                onClick = { doSearch(true) },
                enabled = !searching && keyword.isNotBlank(),
                shape = RoundedCornerShape(18.dp), modifier = Modifier.height(52.dp),
            ) { Text(if (searching) "搜索中" else "搜索") }
        }
        Spacer(Modifier.height(10.dp))
        Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val tabs = listOf("netease" to "网易云", "qq" to "QQ音乐", "kugou" to "酷狗", "qishui" to "汽水", "all" to "全网聚合")
            for ((id, label) in tabs) {
                FilterChip(selected = platform == id, onClick = { platform = id; if (keyword.isNotBlank()) doSearch(true) }, label = { Text(label, fontSize = 12.sp) })
            }
        }
        Spacer(Modifier.height(8.dp))
        if (errorMsg.isNotEmpty()) Text(errorMsg, color = MaterialTheme.colorScheme.error, fontSize = 13.sp, modifier = Modifier.padding(vertical = 4.dp))
        if (results.isEmpty() && !searching && errorMsg.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("输入歌名开始搜索，或在「我的」查看收藏与歌单\n在「一起听」可加入电脑端一起听房间", color = pal.textSecondary, fontSize = 14.sp)
            }
        } else {
            LazyVerticalGrid(
                columns = GridCells.Fixed(columns.coerceIn(1, 3)),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
                contentPadding = PaddingValues(bottom = 24.dp),
            ) {
                items(results, key = { it.key + "_" + it.hashCode() }) { t ->
                    TrackRow(
                        track = t,
                        playingKey = queue.current?.key.takeIf { current },
                        onPlay = { c.player.playTrack(t, results) },
                        onInsertNext = { c.player.insertNext(it) },
                    )
                }
                item(span = { androidx.compose.foundation.lazy.grid.GridItemSpan(columns.coerceIn(1, 3)) }) {
                    if (platform != "all") {
                        Box(Modifier.fillMaxWidth().padding(12.dp), contentAlignment = Alignment.Center) {
                            OutlinedButton(onClick = { page++; doSearch(false) }, enabled = !searching) { Text("加载更多") }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun TogetherScreen(c: FairyContainer, columns: Int, initialInvite: String = "", modifier: Modifier = Modifier) {
    val pal = LocalFairyPalette.current
    val room by c.together.roomState.collectAsState()
    val lyrics by c.together.roomLyrics.collectAsState()
    val lyricIdx by c.together.roomLyricIndex.collectAsState()
    val audioOn by c.together.audioEnabled.collectAsState()
    val brokerCount by c.together.brokerCount.collectAsState()
    val nickname by c.nickname.collectAsState()

    var codeInput by remember { mutableStateOf(initialInvite) }
    var passInput by remember { mutableStateOf("") }
    var nameInput by remember { mutableStateOf(nickname) }
    var roomTab by remember { mutableIntStateOf(0) } // 0 搜歌插歌 1 房间列表 2 歌词 3 聊天
    var searchKw by remember { mutableStateOf("") }
    var searchRes by remember { mutableStateOf<List<Track>>(emptyList()) }
    var searching by remember { mutableStateOf(false) }
    var chatText by remember { mutableStateOf("") }
    var showPassRetry by remember { mutableStateOf(false) }
    var newPass by remember { mutableStateOf("") }
    var modeSlider by remember { mutableIntStateOf(0) } // 0 云端 1 局域网
    val scope = rememberCoroutineScope()
    val scroll = rememberScrollState()

    LaunchedEffect(initialInvite) { if (initialInvite.isNotBlank()) codeInput = initialInvite }
    LaunchedEffect(room.status) {
        if (room.status.contains("密码不正确")) showPassRetry = true
    }

    Column(modifier = modifier.fillMaxSize().verticalScroll(scroll).padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Spacer(Modifier.height(12.dp))
        SectionTitle("一起听", "多 Broker 冗余信令 + Cloudflare TURN 中继 + 原地 ICE 恢复，长时间稳定同步")

        // 云端 / 局域网切换滑块（外观与滑块语义对齐桌面端）
        Card(colors = CardDefaults.cardColors(containerColor = pal.surfaceGlass), shape = RoundedCornerShape(18.dp)) {
            Column(Modifier.fillMaxWidth().padding(14.dp)) {
                Text("连接模式", color = pal.textSecondary, fontSize = 12.sp)
                Spacer(Modifier.height(8.dp))
                Row(Modifier.fillMaxWidth().background(pal.bgElevated, RoundedCornerShape(12.dp)).padding(4.dp)) {
                    for ((idx, label) in listOf("云端跨网", "局域网").withIndex()) {
                        Box(
                            modifier = Modifier.weight(1f)
                                .background(if (modeSlider == idx) pal.accent else androidx.compose.ui.graphics.Color.Transparent, RoundedCornerShape(10.dp))
                                .clickable { modeSlider = idx }.padding(vertical = 9.dp),
                            contentAlignment = Alignment.Center,
                        ) { Text(label, color = if (modeSlider == idx) pal.bg else pal.text, fontWeight = FontWeight.SemiBold, fontSize = 13.sp) }
                    }
                }
                if (modeSlider == 1) {
                    Spacer(Modifier.height(8.dp))
                    Text("局域网模式已在电脑端提供；手机版首版专注云端跨网互通，可直接加入电脑端开启的云端房间。", color = pal.textSecondary, fontSize = 12.sp)
                } else {
                    Spacer(Modifier.height(8.dp))
                    Text("当前可用信令线路：$brokerCount/4 · 支持粘贴 fairymusic:// 邀请链接自动解密入房", color = pal.textSecondary, fontSize = 12.sp)
                }
            }
        }

        if (room.roomCode.isEmpty()) {
            Card(colors = CardDefaults.cardColors(containerColor = pal.surfaceGlass), shape = RoundedCornerShape(20.dp)) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("加入一起听房间", color = pal.text, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                    OutlinedTextField(value = codeInput, onValueChange = { codeInput = it }, label = { Text("6 位房间码 / 邀请链接") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(value = passInput, onValueChange = { passInput = it }, label = { Text("房间密码（选填）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(value = nameInput, onValueChange = { nameInput = it }, label = { Text("你的昵称") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Button(
                            onClick = { c.together.join(codeInput, passInput, nameInput) },
                            enabled = modeSlider == 0, modifier = Modifier.weight(1f),
                        ) { Text(if (room.status.isNotBlank() && room.status.contains("密码")) "重新加入" else "连接房间") }
                        if (room.status.isNotEmpty()) TextButton(onClick = { c.together.leave() }) { Text("清除状态") }
                    }
                    if (room.status.isNotEmpty()) Text(room.status, color = pal.accent, fontSize = 13.sp)
                }
            }
        } else {
            Card(colors = CardDefaults.cardColors(containerColor = pal.surfaceGlass), shape = RoundedCornerShape(22.dp)) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Column {
                            Text("房间码  ${room.roomCode}", color = pal.text, fontWeight = FontWeight.Bold, fontSize = 20.sp)
                            Text(if (room.connected) "已连接 · ${room.members.size} 人在线" else "链路维护中 · ${room.status.ifBlank { "自动重连中…" }}",
                                color = if (room.connected) pal.accent else pal.textSecondary, fontSize = 12.sp)
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            OutlinedButton(onClick = { c.together.toggleAudio() }, contentPadding = PaddingValues(horizontal = 10.dp)) { Text(if (audioOn) "静音房主" else "恢复声音", fontSize = 11.sp) }
                            OutlinedButton(onClick = { c.together.leave() }, contentPadding = PaddingValues(horizontal = 10.dp)) { Text("退出", fontSize = 11.sp) }
                        }
                    }
                    if (room.status.isNotEmpty()) Text(room.status, color = pal.accent, fontSize = 12.sp)

                    HorizontalDivider(color = pal.border)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        CoverImage(room.song?.cover ?: "", size = 72.dp, corner = 14.dp)
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(room.song?.title ?: "等待房主播放歌曲", color = pal.text, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(room.song?.artist ?: "", color = pal.textSecondary, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
                    LaunchedEffect(room.receivedAtMs, room.positionMs, room.playing) {
                        while (true) { now = System.currentTimeMillis(); kotlinx.coroutines.delay(1000) }
                    }
                    val pos = room.estimatedPositionMs(now)
                    val dur = room.durationMs.coerceAtLeast(1L)
                    Slider(
                        value = pos.toFloat().coerceIn(0f, dur.toFloat()),
                        onValueChange = { c.together.sendSeek(it / 1000.0) },
                        valueRange = 0f..dur.toFloat(),
                        colors = SliderDefaults.colors(thumbColor = pal.accent, activeTrackColor = pal.accent),
                    )
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text("${formatTimeMs(pos)} / ${formatTimeMs(room.durationMs)}", color = pal.textSecondary, fontSize = 12.sp)
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            TextButton(onClick = { c.together.sendCmd("prev") }) { Text("上一首", fontSize = 12.sp) }
                            Button(onClick = { c.together.sendCmd(if (room.playing) "pause" else "play") }, shape = RoundedCornerShape(50), contentPadding = PaddingValues(horizontal = 18.dp)) {
                                Text(if (room.playing) "暂停" else "播放", fontSize = 12.sp)
                            }
                            TextButton(onClick = { c.together.sendCmd("next") }) { Text("下一首", fontSize = 12.sp) }
                        }
                    }
                    if (showPassRetry) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            OutlinedTextField(value = newPass, onValueChange = { newPass = it }, placeholder = { Text("输入房间密码", fontSize = 12.sp) }, modifier = Modifier.weight(1f).height(48.dp), singleLine = true)
                            Spacer(Modifier.width(8.dp))
                            Button(onClick = { c.together.updatePasswordAndRetry(newPass); showPassRetry = false }) { Text("重试", fontSize = 12.sp) }
                        }
                    }
                }
            }

            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for ((i, label) in listOf("搜歌插歌", "房间列表(${room.queue.size})", "歌词", "聊天(${room.chat.size})").withIndex()) {
                    FilterChip(selected = roomTab == i, onClick = { roomTab = i }, label = { Text(label, fontSize = 12.sp) })
                }
            }

            when (roomTab) {
                0 -> {
                    // 在他人歌单/一起听中随时搜索自己的歌并插到房主下一首
                    Card(colors = CardDefaults.cardColors(containerColor = pal.surfaceGlass), shape = RoundedCornerShape(18.dp)) {
                        Column(Modifier.padding(14.dp)) {
                            Text("把歌插到房主「下一首」（无需离开他人歌单）", color = pal.text, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                            Spacer(Modifier.height(8.dp))
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                OutlinedTextField(value = searchKw, onValueChange = { searchKw = it }, placeholder = { Text("搜索你想听的歌") }, singleLine = true, modifier = Modifier.weight(1f))
                                Spacer(Modifier.width(8.dp))
                                Button(onClick = {
                                    if (searchKw.isBlank()) return@Button
                                    scope.launch {
                                        searching = true
                                        try { searchRes = c.providers.search(searchKw.trim(), c.defaultPlatform.value, 1) } catch (_: Throwable) {}
                                        searching = false
                                    }
                                }, enabled = !searching) { Text(if (searching) "..." else "搜索", fontSize = 12.sp) }
                            }
                            Spacer(Modifier.height(10.dp))
                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                for (t in searchRes) {
                                    TrackRow(track = t, playingKey = null, onPlay = { c.together.addSongNext(t) }, onInsertNext = { c.together.addSongNext(it) }, insertLabel = "插下一首")
                                }
                            }
                        }
                    }
                }
                1 -> {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (room.queue.isEmpty()) Text("房主尚未共享歌单", color = pal.textSecondary, fontSize = 13.sp)
                        for (t in room.queue) {
                            TrackRow(track = t, playingKey = room.song?.key, onPlay = { c.together.sendCmd("playAt", t.id) }, onInsertNext = { c.together.addSongNext(it) }, insertLabel = "加下一首")
                        }
                    }
                }
                2 -> {
                    Box(Modifier.fillMaxWidth().height(380.dp), contentAlignment = Alignment.Center) {
                        BlurLyricList(lines = lyrics, activeIndex = lyricIdx, onSeekMs = { c.together.sendSeek(it / 1000.0) })
                    }
                }
                3 -> {
                    Card(colors = CardDefaults.cardColors(containerColor = pal.surfaceGlass), shape = RoundedCornerShape(18.dp)) {
                        Column(Modifier.padding(14.dp)) {
                            Column(Modifier.height(240.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                for (m in room.chat.takeLast(50)) {
                                    Text("${m.name}：${m.text}", color = pal.text, fontSize = 13.sp)
                                }
                            }
                            Spacer(Modifier.height(8.dp))
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                OutlinedTextField(value = chatText, onValueChange = { chatText = it }, placeholder = { Text("发一句话…") }, modifier = Modifier.weight(1f), singleLine = true)
                                Spacer(Modifier.width(8.dp))
                                Button(onClick = { if (c.together.sendChat(chatText)) chatText = "" }) { Text("发送") }
                            }
                        }
                    }
                }
            }
        }
        Spacer(Modifier.height(20.dp))
    }
}

@Composable
fun MineScreen(c: FairyContainer, columns: Int, modifier: Modifier = Modifier) {
    val pal = LocalFairyPalette.current
    val fav by c.player.favorites.collectAsState()
    val history by c.player.history.collectAsState()
    val playlists by c.player.playlists.collectAsState()
    val queue by c.player.queue.collectAsState()
    var tab by remember { mutableIntStateOf(0) }
    var newName by remember { mutableStateOf("") }
    var selectedPl by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    Column(modifier = modifier.fillMaxSize().padding(horizontal = 16.dp)) {
        Spacer(Modifier.height(12.dp))
        SectionTitle("我的音乐", "收藏、播放历史与本地歌单均保存在本机数据库")
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(selected = tab == 0, onClick = { tab = 0; selectedPl = null }, label = { Text("我喜欢(${fav.size})", fontSize = 12.sp) })
            FilterChip(selected = tab == 1, onClick = { tab = 1; selectedPl = null }, label = { Text("最近播放(${history.size})", fontSize = 12.sp) })
            FilterChip(selected = tab == 2, onClick = { tab = 2 }, label = { Text("歌单(${playlists.size})", fontSize = 12.sp) })
        }
        Spacer(Modifier.height(12.dp))
        if (tab == 2 && selectedPl == null) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(value = newName, onValueChange = { newName = it }, placeholder = { Text("新建歌单名称") }, modifier = Modifier.weight(1f), singleLine = true)
                Spacer(Modifier.width(8.dp))
                Button(onClick = { if (newName.isNotBlank()) { c.player.savePlaylist(newName, emptyList()); newName = "" } }) { Text("新建") }
            }
            Spacer(Modifier.height(10.dp))
            LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                items(playlists.keys.toList()) { name ->
                    Card(modifier = Modifier.fillMaxWidth().clickable { selectedPl = name }, colors = CardDefaults.cardColors(containerColor = pal.surfaceGlass)) {
                        Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text("♫  $name", color = pal.text, fontWeight = FontWeight.SemiBold)
                            Text("${playlists[name]?.size ?: 0} 首", color = pal.textSecondary, fontSize = 12.sp)
                        }
                    }
                }
            }
        } else {
            val list = when {
                tab == 0 -> fav
                tab == 1 -> history
                else -> playlists[selectedPl] ?: emptyList()
            }
            if (selectedPl != null) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = { selectedPl = null }) { Text("< 返回歌单列表", color = pal.accent) }
                    Text(selectedPl ?: "", color = pal.text, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                    if (list.isNotEmpty()) TextButton(onClick = { c.player.playTrack(list.first(), list) }) { Text("播放全部", color = pal.accent, fontSize = 12.sp) }
                }
            } else if (list.isNotEmpty() && tab != 1) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    TextButton(onClick = { c.player.playTrack(list.first(), list) }) { Text("播放全部", color = pal.accent, fontSize = 12.sp) }
                }
            }
            LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp), contentPadding = PaddingValues(bottom = 24.dp)) {
                items(list, key = { it.key }) { t ->
                    TrackRow(track = t, playingKey = queue.current?.key, onPlay = { c.player.playTrack(t, list) }, onInsertNext = { c.player.insertNext(it) })
                }
            }
        }
    }
}

@Composable
fun SettingsScreen(c: FairyContainer, modifier: Modifier = Modifier) {
    val pal = LocalFairyPalette.current
    val themeKey by c.themeKey.collectAsState()
    val nickname by c.nickname.collectAsState()
    val watercolor by c.watercolor.collectAsState()
    val defPlat by c.defaultPlatform.collectAsState()
    val scope = rememberCoroutineScope()
    var nameEdit by remember(nickname) { mutableStateOf(nickname) }

    Column(modifier = modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Spacer(Modifier.height(12.dp))
        SectionTitle("设置与主题", "四套主题与电脑版 token 对齐：玻璃深色 / 玻璃浅色 / 墨黑 / 樱花")

        Card(colors = CardDefaults.cardColors(containerColor = pal.surfaceGlass), shape = RoundedCornerShape(20.dp)) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("主题外观", color = pal.text, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                for (p in AllFairyPalettes.chunked(2)) {
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                        for (opt in p) {
                            val sel = themeKey == opt.key
                            Card(
                                modifier = Modifier.weight(1f).clickable { c.setTheme(opt.key) },
                                colors = CardDefaults.cardColors(containerColor = opt.bg),
                                border = CardDefaults.outlinedCardBorder().copy(brush = androidx.compose.ui.graphics.SolidColor(if (sel) opt.accent else opt.border)),
                                shape = RoundedCornerShape(16.dp),
                            ) {
                                Column(Modifier.padding(14.dp)) {
                                    Box(Modifier.fillMaxWidth().height(36.dp).background(opt.bgElevated, RoundedCornerShape(8.dp))) {
                                        Box(Modifier.align(Alignment.CenterStart).padding(start = 10.dp).size(18.dp).background(opt.accent, RoundedCornerShape(9.dp)))
                                    }
                                    Spacer(Modifier.height(8.dp))
                                    Text(opt.label, color = opt.text, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                                }
                            }
                        }
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                    Text("封面水彩主界面底色（淡然不浓艳）", color = pal.text, modifier = Modifier.weight(1f), fontSize = 14.sp)
                    Switch(checked = watercolor, onCheckedChange = { c.setWatercolor(it) })
                }
            }
        }

        Card(colors = CardDefaults.cardColors(containerColor = pal.surfaceGlass), shape = RoundedCornerShape(20.dp)) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("偏好设置", color = pal.text, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(value = nameEdit, onValueChange = { nameEdit = it }, label = { Text("一起听昵称") }, modifier = Modifier.weight(1f), singleLine = true)
                    Spacer(Modifier.width(8.dp))
                    Button(onClick = { c.setNickname(nameEdit) }) { Text("保存") }
                }
                Text("默认搜索平台", color = pal.textSecondary, fontSize = 12.sp)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for ((id, label) in listOf("netease" to "网易云", "qq" to "QQ音乐", "kugou" to "酷狗")) {
                        FilterChip(selected = defPlat == id, onClick = { c.setDefaultPlatform(id) }, label = { Text(label, fontSize = 12.sp) })
                    }
                }
            }
        }

        Card(colors = CardDefaults.cardColors(containerColor = pal.surfaceGlass), shape = RoundedCornerShape(20.dp)) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("关于本机版", color = pal.text, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                Text("Fairy Music 移动原生版 1.0.0 (1)\n兼容电脑版 6.9.96 一起听云端协议（MQTT 多线路冗余 / 加密房间 v3 / ntfy 备用总线 / Cloudflare TURN）。\n支持手机竖屏、横屏与平板多窗口宽度自适应。", color = pal.textSecondary, fontSize = 12.sp, lineHeight = 20.sp)
            }
        }
        Spacer(Modifier.height(24.dp))
    }
}
