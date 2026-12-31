package music.fairy.player

import android.app.PendingIntent
import android.content.ComponentName
import android.content.Intent
import android.os.Binder
import android.os.IBinder
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService

class PlaybackService : MediaSessionService() {
    inner class LocalBinder : Binder() {
        val service: PlaybackService get() = this@PlaybackService
    }

    private var localBinder: LocalBinder? = null
    lateinit var exoPlayer: ExoPlayer
        private set
    var session: MediaSession? = null
        private set

    private var httpDataSourceFactory: DefaultHttpDataSource.Factory? = null

    override fun onCreate() {
        super.onCreate()
        localBinder = LocalBinder()
        val attrs = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build()
        val ds = DefaultHttpDataSource.Factory()
        httpDataSourceFactory = ds
        dsFactory = ds
        exoPlayer = ExoPlayer.Builder(this)
            .setMediaSourceFactory(DefaultMediaSourceFactory(ds))
            .setAudioAttributes(attrs, true)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_LOCAL)
            .build()

        val openAppIntent = packageManager.getLaunchIntentForPackage(packageName)
        val pi: PendingIntent = if (openAppIntent != null) {
            PendingIntent.getActivity(this, 0, openAppIntent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        } else {
            PendingIntent.getActivity(this, 0, Intent(this, Class.forName("music.fairy.MainActivity")), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }
        val builder = MediaSession.Builder(this, exoPlayer)
            .setSessionActivity(pi)
        session = builder.build()
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

    override fun onBind(intent: Intent?): IBinder? {
        val local = localBinder
        if (local != null && intent?.action == "music.fairy.action.LOCAL_BIND") return local
        return super.onBind(intent)
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        if (!exoPlayer.isPlaying) super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        try { session?.release() } catch (_: Throwable) {}
        session = null
        try { exoPlayer.release() } catch (_: Throwable) {}
        localBinder = null
        super.onDestroy()
    }

    companion object {
        @Volatile var dsFactory: DefaultHttpDataSource.Factory? = null
        const val ACTION_LOCAL_BIND = "music.fairy.action.LOCAL_BIND"
        fun simpleMediaItem(track: music.fairy.domain.Track, url: String): MediaItem =
            MediaItem.Builder()
                .setMediaId(track.key)
                .setUri(url)
                .setMediaMetadata(
                    MediaMetadata.Builder()
                        .setTitle(track.title)
                        .setArtist(track.artist)
                        .setAlbumTitle(track.album)
                        .setArtworkUri(if (track.cover.isNotBlank()) android.net.Uri.parse(track.cover) else null)
                        .build()
                )
                .build()
    }
}
