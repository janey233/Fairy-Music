package music.fairy

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import org.webrtc.PeerConnectionFactory

class FairyApplication : Application() {
    // Application 级单例：横竖屏旋转、尺寸变化、Activity 重建都不丢失播放队列与一起听状态
    val container: FairyContainer by lazy { FairyContainer(applicationContext) }

    override fun onCreate() {
        super.onCreate()
        val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannel(
            NotificationChannel("fairy_playback", "音乐播放", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Fairy Music 后台播放与媒体控制通知"
                setShowBadge(false)
            }
        )
        try {
            PeerConnectionFactory.initialize(
                PeerConnectionFactory.InitializationOptions.builder(this).createInitializationOptions()
            )
        } catch (_: Throwable) {
        }
    }
}
