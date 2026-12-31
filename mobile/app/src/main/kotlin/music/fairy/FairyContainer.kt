package music.fairy

import android.content.Context
import android.graphics.drawable.BitmapDrawable
import coil.ImageLoader
import coil.request.ImageRequest
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import music.fairy.player.PlayerManager
import music.fairy.providers.ProviderHub
import music.fairy.together.TogetherManager
import music.fairy.ui.computeCoverColor
import music.fairy.ui.paletteByKey
import androidx.compose.ui.graphics.Color

class FairyContainer(context: Context) {
    val appContext: Context = context.applicationContext
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    val providers = ProviderHub()
    val player = PlayerManager(appContext, scope, providers)
    val together = TogetherManager(appContext, scope, providers)

    private val prefs = appContext.getSharedPreferences("fairy_ui_prefs", Context.MODE_PRIVATE)

    private val _themeKey = MutableStateFlow(prefs.getString("theme_key", "glassDark") ?: "glassDark")
    val themeKey: StateFlow<String> = _themeKey

    private val _nickname = MutableStateFlow(prefs.getString("nickname", "手机听众") ?: "手机听众")
    val nickname: StateFlow<String> = _nickname

    private val _watercolor = MutableStateFlow(prefs.getBoolean("watercolor", true))
    val watercolor: StateFlow<Boolean> = _watercolor

    private val _coverAccent = MutableStateFlow<Color?>(null)
    val coverAccent: StateFlow<Color?> = _coverAccent

    private val _defaultPlatform = MutableStateFlow(prefs.getString("platform", "netease") ?: "netease")
    val defaultPlatform: StateFlow<String> = _defaultPlatform

    private val _pendingDeepLink = MutableStateFlow("")
    val pendingDeepLink: StateFlow<String> = _pendingDeepLink

    // 首页搜索状态跨 Tab 切换与平板尺寸变化保留
    var homeKeyword = androidx.compose.runtime.mutableStateOf("")
    var homePlatform = androidx.compose.runtime.mutableStateOf(prefs.getString("platform", "netease") ?: "netease")
    val homeResults = androidx.compose.runtime.mutableStateListOf<music.fairy.domain.Track>()
    var homeSearched = androidx.compose.runtime.mutableStateOf(false)

    init {
        // 跟随正在播放的歌曲封面提取主色，驱动淡然水彩底色
        scope.launch {
            player.queue.collect { q ->
                val cover = q.current?.cover ?: ""
                val col = extractColor(cover)
                _coverAccent.value = col
            }
        }
    }

    private suspend fun extractColor(url: String): Color? = withContext(Dispatchers.IO) {
        if (url.isBlank()) return@withContext null
        try {
            val loader = ImageLoader(appContext)
            val req = ImageRequest.Builder(appContext).data(url).allowHardware(false).size(200, 200).build()
            val result = loader.execute(req).drawable
            val bmp = (result as? BitmapDrawable)?.bitmap ?: return@withContext null
            computeCoverColor(bmp)
        } catch (_: Throwable) { null }
    }

    fun setTheme(key: String) {
        _themeKey.value = paletteByKey(key).key
        prefs.edit().putString("theme_key", _themeKey.value).apply()
    }

    fun setNickname(name: String) {
        val n = name.trim().ifBlank { "手机听众" }.take(24)
        _nickname.value = n
        together.selfName = n
        prefs.edit().putString("nickname", n).apply()
    }

    fun setWatercolor(on: Boolean) {
        _watercolor.value = on
        prefs.edit().putBoolean("watercolor", on).apply()
    }

    fun setDefaultPlatform(p: String) {
        _defaultPlatform.value = p
        prefs.edit().putString("platform", p).apply()
    }

    fun onDeepLink(url: String) { _pendingDeepLink.value = url }
}
