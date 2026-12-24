package com.fairy.music;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.MediaPlayer;
import android.media.PlaybackParams;
import android.media.audiofx.BassBoost;
import android.media.audiofx.Equalizer;
import android.media.audiofx.LoudnessEnhancer;
import android.media.audiofx.Virtualizer;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.os.PowerManager;
import android.util.Log;

import com.fairy.music.audio.AudioEngine;
import com.fairy.music.audio.AudioModels.*;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Fairy Music Android 后台播放服务。
 * 使用系统 MediaPlayer + MediaSession + 前台通知，不依赖第三方库。
 * 队列与播放模式由 WebView 下发；通知栏 / 锁屏 / 耳机按键通过 MediaSession 控制。
 */
public class PlaybackService extends Service {
    private static final String TAG = "FairyPlayback";
    public static final String CHANNEL_ID = "fairy_playback";
    private static final int NOTIF_ID = 1001;

    public static final String ACTION_PLAY_QUEUE = "com.fairy.music.PLAY_QUEUE";
    public static final String ACTION_SET_QUEUE = "com.fairy.music.SET_QUEUE";
    public static final String ACTION_TOGGLE = "com.fairy.music.TOGGLE";
    public static final String ACTION_PLAY = "com.fairy.music.PLAY";
    public static final String ACTION_PAUSE = "com.fairy.music.PAUSE";
    public static final String ACTION_NEXT = "com.fairy.music.NEXT";
    public static final String ACTION_PREV = "com.fairy.music.PREV";
    public static final String ACTION_SEEK = "com.fairy.music.SEEK";
    public static final String ACTION_MODE = "com.fairy.music.MODE";
    public static final String ACTION_SPEED = "com.fairy.music.SPEED";
    public static final String ACTION_SLEEP = "com.fairy.music.SLEEP";
    public static final String ACTION_STOP = "com.fairy.music.STOP";

    private static final String FX_PREFS = "fairy_fx";
    private static final int FX_MAX_BANDS = 10;
    private static final short[] FX_BASE_LEVELS_5 = {60, 230, 910, 3600, 14000};
    private static final String[] FX_PRESET_IDS = {"pop", "rock", "classical", "jazz", "vocal", "bass", "treble"};
    private static final String[] FX_PRESET_NAMES = {"流行", "摇滚", "古典", "爵士", "人声", "低音", "高音"};
    private static final int[][] FX_PRESET_LEVELS = {
            {20, 45, 20, -10, 15},
            {45, 25, -10, 25, 45},
            {30, 15, -10, 15, 35},
            {25, 15, 5, 20, 30},
            {-15, 0, 35, 45, 20},
            {45, 30, 10, -5, 0},
            {-5, 0, 15, 35, 45}
    };

    private static final String UA = "Mozilla/5.0 (Linux; Android 14; Fairy Music) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36";
    private static final String DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

    private static volatile PlaybackService instance;

    /* v2.5：平台账号凭证提供者（由 MainActivity 注入，仅用于解析歌曲地址与媒体请求） */
    public interface CookieProvider {
        String cookieFor(String platform);
    }

    private static volatile CookieProvider cookieProvider;

    public static void setCookieProvider(CookieProvider provider) {
        cookieProvider = provider;
    }

    private static String cookieFor(String platform) {
        CookieProvider p = cookieProvider;
        if (p == null || platform == null) return "";
        try {
            String c = p.cookieFor(platform);
            return c == null ? "" : c;
        } catch (Exception e) {
            return "";
        }
    }

    private static String cookieValue(String cookie, String key) {
        if (cookie == null || cookie.isEmpty() || key == null) return "";
        for (String part : cookie.split(";")) {
            String kv = part.trim();
            int eq = kv.indexOf('=');
            if (eq <= 0) continue;
            if (key.equals(kv.substring(0, eq).trim())) return kv.substring(eq + 1).trim();
        }
        return "";
    }

    private static String qqUin(String cookie) {
        String[] keys = {"uin", "p_uin", "luin"};
        for (String k : keys) {
            String v = cookieValue(cookie, k);
            if (v.startsWith("o") || v.startsWith("O")) v = v.substring(1);
            if (!v.isEmpty() && v.matches("\\d+")) return v;
        }
        return "";
    }

    private static class Track {
        String id = "";
        String title = "";
        String artist = "";
        String album = "";
        String cover = "";
        String url = "";
        String source = "netease";
        String mid = "";
        String mediaMid = "";
        String hash = "";
        String hqHash = "";
        int br = 320000;
        long duration = 0;
        boolean preview = false;
        int previewEnd = 0;
        String resolveError = "";
    }

    private final List<Track> queue = new ArrayList<>();
    private MediaPlayer player;
    // v7：本地文件走新的原生解码/输出引擎（MediaCodec 优先 + 独立库兜底，AudioTrack 输出），在线流仍用 MediaPlayer
    private AudioEngine audioEngine;
    private ParcelFileDescriptor localPfd;
    private java.io.File localLinkFile;
    private MediaSession session;
    private AudioManager audioManager;
    private AudioFocusRequest focusRequest;
    private boolean resumeAfterFocus = false;
    private boolean isForeground = false;
    private boolean wantPlaying = false;
    private int consecutiveErrors = 0;
    private int tickCount = 0;
    private int resolveToken = 0;

    // 媒体元数据 / 通知封面
    private boolean metadataDirty = true;
    private String metaTrackId = "";
    private Bitmap coverBitmap;
    private String coverKey = "";
    private String coverLoadingKey = "";

    // 睡眠定时
    private long sleepAt = 0L;
    private boolean sleepAfterTrack = false;

    // 系统音效
    private Equalizer fxEq;
    private BassBoost fxBass;
    private Virtualizer fxVirtual;
    private LoudnessEnhancer fxLoudness;
    private int fxSessionId = 0;

    private volatile String status = "idle"; // idle / preparing / playing / paused / ended / error
    private volatile int index = -1;
    private volatile int mode = 1; // 0 顺序播放 1 列表循环 2 单曲循环 3 随机播放
    private volatile float playbackSpeed = 1f;
    private volatile long positionMs = 0;
    private volatile long durationMs = 0;
    private volatile int errorSeq = 0;
    private volatile String lastError = "";
    private volatile String trackId = "";
    private volatile boolean previewMode = false;
    private volatile int previewEndSec = 0;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final NoisyReceiver noisyReceiver = new NoisyReceiver();

    private final Runnable ticker = new Runnable() {
        @Override
        public void run() {
            MediaPlayer mp = player;
            AudioEngine eng = audioEngine;
            if (eng != null && "playing".equals(status)) {
                positionMs = Math.max(0, (long) (eng.positionSeconds() * 1000.0));
                tickCount++;
                if (tickCount % 4 == 0) updateMediaSession();
                if (tickCount % 40 == 0) syncWidget();
                main.postDelayed(this, 250);
                return;
            }
            if (mp != null && "playing".equals(status)) {
                try {
                    positionMs = Math.max(0, mp.getCurrentPosition());
                    int d = mp.getDuration();
                    if (d > 0) durationMs = d;
                } catch (Exception ignored) {
                }
                tickCount++;
                if (tickCount % 4 == 0) updateMediaSession();
                if (tickCount % 40 == 0) syncWidget();
                main.postDelayed(this, 250);
            }
        }
    };

    private final Runnable sleepTicker = new Runnable() {
        @Override
        public void run() {
            main.removeCallbacks(this);
            if (sleepAt <= 0 && !sleepAfterTrack) return;
            if (sleepAt > 0 && System.currentTimeMillis() >= sleepAt) {
                sleepAt = 0L;
                sleepAfterTrack = false;
                if ("playing".equals(status) || "preparing".equals(status)) {
                    pausePlayback();
                } else {
                    publishState();
                }
                return;
            }
            main.postDelayed(this, 1000);
        }
    };

    private final Runnable errorAdvance = new Runnable() {
        @Override
        public void run() {
            advanceAfterError();
        }
    };

    private class NoisyReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) {
                pausePlayback();
            }
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        try {
            audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        } catch (Exception ignored) {
        }
        ensureChannel();
        try {
            session = new MediaSession(this, "FairyMusic");
            session.setCallback(new MediaSession.Callback() {
                @Override
                public void onPlay() {
                    resumePlayback();
                }

                @Override
                public void onPause() {
                    pausePlayback();
                }

                @Override
                public void onSkipToNext() {
                    nextTrack(true);
                }

                @Override
                public void onSkipToPrevious() {
                    previousTrack(true);
                }

                @Override
                public void onSeekTo(long pos) {
                    seekTo((int) pos);
                }

                @Override
                public void onStop() {
                    stopPlayback();
                }
            });
            session.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
            session.setActive(true);
        } catch (Exception e) {
            Log.w(TAG, "MediaSession init failed", e);
        }
        IntentFilter filter = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(noisyReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(noisyReceiver, filter);
            }
        } catch (Exception ignored) {
        }
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) return START_NOT_STICKY;
        String action = intent.getAction();
        if (action == null) return START_NOT_STICKY;
        try {
            switch (action) {
                case ACTION_PLAY_QUEUE:
                    startAsForeground();
                    handlePlayQueue(intent);
                    break;
                case ACTION_SET_QUEUE:
                    handleSetQueue(intent);
                    break;
                case ACTION_TOGGLE:
                    togglePlayback();
                    break;
                case ACTION_PLAY:
                    resumePlayback();
                    break;
                case ACTION_PAUSE:
                    pausePlayback();
                    break;
                case ACTION_NEXT:
                    nextTrack(true);
                    break;
                case ACTION_PREV:
                    previousTrack(true);
                    break;
                case ACTION_SEEK:
                    seekTo(intent.getIntExtra("ms", 0));
                    break;
                case ACTION_MODE:
                    mode = clampMode(intent.getIntExtra("mode", mode));
                    publishState();
                    break;
                case ACTION_SPEED:
                    applySpeedCommand(intent.getLongExtra("value", 100));
                    break;
                case ACTION_SLEEP:
                    applySleepCommand(intent.getLongExtra("value", 0));
                    break;
                case ACTION_STOP:
                    stopPlayback();
                    break;
                default:
                    break;
            }
        } catch (Exception e) {
            Log.w(TAG, "command failed: " + action, e);
        }
        return START_NOT_STICKY;
    }

    private static int clampMode(int m) {
        if (m < 0 || m > 3) return 1;
        return m;
    }

    /* v2.12：播放倍速（0.5x ~ 2.0x，保持原音高；仅播放中动态生效，暂停后恢复播放时自动带上） */
    private void applySpeedCommand(long percent) {
        if (percent < 50) percent = 50;
        if (percent > 200) percent = 200;
        playbackSpeed = percent / 100f;
        if (player != null && "playing".equals(status)) applyPlaybackSpeed(player);
        publishState();
    }

    private void applyPlaybackSpeed(MediaPlayer mp) {
        if (mp == null || Build.VERSION.SDK_INT < 23) return;
        float target = playbackSpeed;
        try {
            PlaybackParams params = null;
            try {
                params = mp.getPlaybackParams();
            } catch (Exception ignored) {
            }
            if (params == null) params = new PlaybackParams();
            params.setSpeed(target);
            mp.setPlaybackParams(params);
        } catch (Exception e) {
            Log.w(TAG, "applyPlaybackSpeed failed", e);
            if (playbackSpeed != 1f) {
                playbackSpeed = 1f;
                publishState();
            }
        }
    }

    private List<Track> parseQueueList(String json) {
        List<Track> out = new ArrayList<>();
        try {
            JSONArray arr = new JSONArray(json == null ? "[]" : json);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                Track t = new Track();
                t.id = o.optString("id", "");
                t.title = o.optString("title", "未知歌曲");
                t.artist = o.optString("artist", "未知歌手");
                t.album = o.optString("album", "");
                t.cover = o.optString("cover", "");
                t.url = o.optString("url", "");
                if (t.url == null || "null".equals(t.url.trim())) t.url = "";
                t.source = o.optString("source", "netease");
                t.mid = o.optString("mid", "");
                t.mediaMid = o.optString("mediaMid", "");
                t.hash = o.optString("hash", "");
                t.hqHash = o.optString("hqHash", "");
                int br = o.optInt("br", 320000);
                if (br < 160000) t.br = 128000;
                else if (br < 256000) t.br = 192000;
                else t.br = 320000;
                t.duration = o.optLong("duration", 0);
                out.add(t);
            }
        } catch (Exception e) {
            Log.w(TAG, "parse queue failed", e);
        }
        return out;
    }

    private void handlePlayQueue(Intent intent) {
        String json = intent.getStringExtra("queue");
        int startIndex = intent.getIntExtra("index", 0);
        mode = clampMode(intent.getIntExtra("mode", mode));
        main.removeCallbacks(errorAdvance);
        queue.clear();
        queue.addAll(parseQueueList(json));
        consecutiveErrors = 0;
        if (queue.isEmpty()) {
            status = "idle";
            index = -1;
            trackId = "";
            publishState();
            stopPlayback();
            return;
        }
        if (startIndex < 0 || startIndex >= queue.size()) startIndex = 0;
        playIndex(startIndex);
    }

    // 仅更新队列内容与当前索引，不重启当前正在播放的 MediaPlayer（用于「下一首播放 / 加入队列 / 移除队列」）
    private void handleSetQueue(Intent intent) {
        String json = intent.getStringExtra("queue");
        int newIndex = intent.getIntExtra("index", index);
        mode = clampMode(intent.getIntExtra("mode", mode));
        List<Track> parsed = parseQueueList(json);
        Track oldCur = currentTrack();
        boolean wasActive = "playing".equals(status) || "preparing".equals(status) || "paused".equals(status);
        if (parsed.isEmpty()) {
            if (wasActive) stopPlayback();
            else {
                queue.clear();
                index = -1;
                trackId = "";
                metadataDirty = true;
                coverBitmap = null;
                coverKey = "";
                coverLoadingKey = "";
                publishState();
            }
            return;
        }
        if (newIndex < 0 || newIndex >= parsed.size()) {
            newIndex = -1;
            if (oldCur != null && oldCur.id != null) {
                for (int i = 0; i < parsed.size(); i++) {
                    if (oldCur.id.equals(parsed.get(i).id)) { newIndex = i; break; }
                }
            }
            if (newIndex < 0) newIndex = 0;
        }
        Track newCur = parsed.get(newIndex);
        boolean same = oldCur != null && oldCur.id != null && oldCur.id.equals(newCur.id);
        if (same) {
            if (newCur.url == null || newCur.url.isEmpty()) newCur.url = oldCur.url;
            if (newCur.duration <= 0) newCur.duration = oldCur.duration;
        }
        queue.clear();
        queue.addAll(parsed);
        index = newIndex;
        if (same) {
            publishState();
        } else if (wasActive) {
            playIndex(newIndex);
        } else {
            trackId = newCur.id;
            durationMs = Math.max(0, newCur.duration);
            metadataDirty = true;
            coverBitmap = null;
            coverKey = "";
            coverLoadingKey = "";
            publishState();
        }
    }

    private void applySleepCommand(long value) {
        main.removeCallbacks(sleepTicker);
        if (value < 0) {
            sleepAfterTrack = true;
            sleepAt = 0L;
        } else if (value == 0) {
            sleepAfterTrack = false;
            sleepAt = 0L;
        } else {
            long minutes = Math.min(value, 600);
            sleepAfterTrack = false;
            sleepAt = System.currentTimeMillis() + minutes * 60_000L;
            main.postDelayed(sleepTicker, 1000);
        }
        publishState();
    }

    private void playIndex(int i) {
        if (queue.isEmpty()) return;
        if (i < 0 || i >= queue.size()) i = 0;
        main.removeCallbacks(errorAdvance);
        releasePlayer();
        index = i;
        Track t = queue.get(i);
        trackId = t.id;
        previewMode = t.preview;
        previewEndSec = t.preview ? t.previewEnd : 0;
        positionMs = 0;
        durationMs = Math.max(0, t.duration);
        lastError = "";
        wantPlaying = true;
        status = "preparing";
        metadataDirty = true;
        metaTrackId = "";
        coverBitmap = null;
        coverKey = "";
        coverLoadingKey = "";
        loadCoverForTrack(t);
        startAsForeground();
        publishState();

        final int rtok = ++resolveToken;
        if (t.url == null || t.url.trim().isEmpty()) {
            if ("local".equals(t.source) || "remote".equals(t.source)) {
                markError("缺少播放地址");
                return;
            }
            final Track rt = t;
            new Thread(() -> {
                String resolved = resolveUrlFor(rt);
                main.post(() -> {
                    if (rtok != resolveToken) return;
                    if (resolved == null || resolved.trim().isEmpty()) {
                        String reason = rt.resolveError == null || rt.resolveError.isEmpty() ? "该歌曲需要会员或登录" : rt.resolveError;
                        markError(reason);
                        return;
                    }
                    rt.url = resolved;
                    playIndex(index);
                });
            }, "fairy-url-resolve").start();
            return;
        }
        // v7：本地文件（file:// / content://）统一走新原生解码/输出引擎；网络流继续 MediaPlayer
        if (t.url.startsWith("file://") || t.url.startsWith("content://")) {
            startLocalWithEngine(t, rtok);
            return;
        }
        try {
            MediaPlayer mp = new MediaPlayer();
            AudioAttributes.Builder attrsBuilder = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC);
            if (Build.VERSION.SDK_INT >= 29) {
                // v2.4：允许系统 AudioPlaybackCapture 采集本机播放的声音（一起听房主共享音频）
                attrsBuilder.setAllowedCapturePolicy(AudioAttributes.ALLOW_CAPTURE_BY_ALL);
            }
            AudioAttributes attrs = attrsBuilder.build();
            mp.setAudioAttributes(attrs);
            try {
                mp.setWakeMode(getApplicationContext(), PowerManager.PARTIAL_WAKE_LOCK);
            } catch (Exception ignored) {
            }
            Uri uri = Uri.parse(t.url);
            if (t.url.startsWith("file://")) {
                String fp = uri.getPath();
                mp.setDataSource(fp != null ? fp : t.url.substring(7));
            } else if (t.url.startsWith("content://")) {
                mp.setDataSource(getApplicationContext(), uri);
            } else {
                Map<String, String> headers = new HashMap<>();
                boolean qq = "qq".equals(t.source);
                boolean kg = "kugou".equals(t.source);
                headers.put("User-Agent", (qq || kg) ? DESKTOP_UA : UA);
                headers.put("Referer", qq ? "https://y.qq.com/" : (kg ? "https://www.kugou.com/" : "https://music.163.com/"));
                String mediaCookie = cookieFor(qq ? "qq" : (kg ? "kugou" : "netease"));
                if (!mediaCookie.isEmpty()) headers.put("Cookie", mediaCookie);
                mp.setDataSource(getApplicationContext(), uri, headers);
            }
            mp.setOnPreparedListener(p -> {
                if (player != p) return;
                try {
                    int d = p.getDuration();
                    if (d > 0) durationMs = d;
                } catch (Exception ignored) {
                }
                consecutiveErrors = 0;
                if (wantPlaying) {
                    try {
                        requestAudioFocus();
                        p.start();
                        applyPlaybackSpeed(p);
                        status = "playing";
                        startTicker();
                    } catch (Exception e) {
                        markError("无法开始播放");
                        return;
                    }
                } else {
                    status = "paused";
                }
                publishState();
            });
            mp.setOnCompletionListener(p -> {
                if (player != p) return;
                onTrackCompleted();
            });
            mp.setOnErrorListener((p, what, extra) -> {
                if (player != p) return true;
                markError("播放失败（" + what + "-" + extra + "）");
                return true;
            });
            player = mp;
            setupFxForPlayer(mp.getAudioSessionId());
            mp.prepareAsync();
        } catch (Exception e) {
            Log.w(TAG, "load audio failed source=" + t.source + " id=" + t.id + " err=" + e);
            markError("无法加载音频");
        }
    }

    private void startLocalWithEngine(final Track t, final int rtok) {
        new Thread(() -> {
            ParcelFileDescriptor pfd = null;
            AudioEngine eng = null;
            java.io.File linkFile = null;
            try {
                String path;
                if (t.url.startsWith("file://")) {
                    path = Uri.parse(t.url).getPath();
                    if (path == null || path.isEmpty()) throw new java.io.IOException("无效的本地路径");
                } else {
                    Uri contentUri = Uri.parse(t.url);
                    pfd = getContentResolver().openFileDescriptor(contentUri, "r");
                    if (pfd == null) throw new java.io.IOException("无法打开本地媒体");
                    String ext = "";
                    android.database.Cursor cur = null;
                    try {
                        cur = getContentResolver().query(contentUri, new String[]{android.provider.MediaStore.MediaColumns.DISPLAY_NAME}, null, null, null);
                        if (cur != null && cur.moveToFirst()) {
                            String name = cur.getString(0);
                            int dot = name == null ? -1 : name.lastIndexOf('.');
                            if (dot > 0 && dot < name.length() - 1) ext = name.substring(dot + 1).replaceAll("[^A-Za-z0-9]", "");
                        }
                    } catch (Throwable ignored) {
                    } finally {
                        if (cur != null) try { cur.close(); } catch (Throwable ignored) {}
                    }
                    // 通过应用缓存目录下的符号链接把 content:// 映射成带扩展名的真实可读路径：
                    // MediaExtractor 与独立解码库均可直接按路径打开，同时保留容器类型判断。
                    try {
                        java.io.File link = new java.io.File(getCacheDir(), "fairy_local_" + pfd.getFd() + (ext.isEmpty() ? "" : "." + ext));
                        try { java.nio.file.Files.deleteIfExists(link.toPath()); } catch (Throwable ignored) {}
                        java.nio.file.Files.createSymbolicLink(link.toPath(), java.nio.file.Paths.get("/proc/self/fd/" + pfd.getFd()));
                        linkFile = link;
                        path = link.getAbsolutePath();
                    } catch (Throwable e) {
                        path = "/proc/self/fd/" + pfd.getFd();
                    }
                }
                eng = new AudioEngine(getApplicationContext());
                OutputPreferences prefs = new OutputPreferences();
                // Android 公开 AudioTrack 不支持真正独占：不虚报独占；允许整数抽取 PCM（176.4/88.2/44.1k），禁止应用层重采样
                prefs.preferExclusive = false;
                prefs.allowNativeDsd = false;
                prefs.allowDop = false;
                prefs.allowPcmFallback = true;
                prefs.allowResample = false;
                prefs.preferUsbDevice = true;
                prefs.lowLatency = true;
                prefs.volume = 1f;
                final AudioEngine feng = eng;
                feng.setListener(new AudioEngine.Listener() {
                    @Override public void onCompleted() {
                        main.post(() -> {
                            if (audioEngine != feng) return;
                            stopTicker();
                            status = "ended";
                            positionMs = durationMs;
                            publishState();
                            onTrackCompleted();
                        });
                    }
                    @Override public void onError(com.fairy.music.audio.AudioModels.AudioErrorCode code, String message) {
                        main.post(() -> {
                            if (audioEngine != feng) return;
                            markError("解码失败（" + code + "）");
                        });
                    }
                });
                AudioSourceInfo src = eng.open(path, "", prefs);
                final long dur = src != null && src.format != null ? (long) (src.format.durationSeconds * 1000.0) : 0L;
                final ParcelFileDescriptor openedPfd = pfd;
                final java.io.File openedLink = linkFile;
                pfd = null;
                main.post(() -> {
                    if (rtok != resolveToken) {
                        try { feng.stop(); } catch (Throwable ignored) {}
                        try { feng.close(); } catch (Throwable ignored) {}
                        if (openedPfd != null) try { openedPfd.close(); } catch (Throwable ignored) {}
                        if (openedLink != null) try { java.nio.file.Files.deleteIfExists(openedLink.toPath()); } catch (Throwable ignored) {}
                        return;
                    }
                    audioEngine = feng;
                    localPfd = openedPfd;
                    localLinkFile = openedLink;
                    if (dur > 0) durationMs = dur;
                    consecutiveErrors = 0;
                    if (wantPlaying) {
                        try {
                            requestAudioFocus();
                            feng.start();
                            status = "playing";
                            startTicker();
                        } catch (Exception e) {
                            markError("无法开始播放");
                            return;
                        }
                    } else {
                        status = "paused";
                    }
                    publishState();
                });
            } catch (Exception e) {
                Log.w(TAG, "local engine open failed url=" + t.url + " err=" + e);
                if (pfd != null) try { pfd.close(); } catch (Throwable ignored) {}
                if (linkFile != null) try { java.nio.file.Files.deleteIfExists(linkFile.toPath()); } catch (Throwable ignored) {}
                if (eng != null) try { eng.close(); } catch (Throwable ignored) {}
                final boolean stale = rtok != resolveToken;
                if (!stale) main.post(() -> { if (rtok == resolveToken) markError("无法加载音频"); });
            }
        }, "fairy-local-open").start();
    }

    private String resolveUrlFor(Track t) {
        try {
            if ("qq".equals(t.source)) return resolveQQUrl(t);
            if ("kugou".equals(t.source)) return resolveKugouUrl(t);
            return resolveNeteaseUrl(t);
        } catch (Exception e) {
            Log.w(TAG, "resolve url failed: " + t.source + " " + e.getMessage());
            return "";
        }
    }

    private String httpText(String urlStr, String method, String body, Map<String, String> headers, int timeout) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setRequestMethod(method);
        conn.setConnectTimeout(timeout);
        conn.setReadTimeout(timeout);
        conn.setInstanceFollowRedirects(true);
        if (headers != null) {
            for (Map.Entry<String, String> e : headers.entrySet()) {
                conn.setRequestProperty(e.getKey(), e.getValue());
            }
        }
        if (body != null && !"GET".equals(method)) {
            conn.setDoOutput(true);
            byte[] data = body.getBytes(StandardCharsets.UTF_8);
            if (conn.getRequestProperty("Content-Type") == null) {
                conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
            }
            conn.setFixedLengthStreamingMode(data.length);
            OutputStream os = conn.getOutputStream();
            os.write(data);
            os.flush();
            os.close();
        }
        int status = conn.getResponseCode();
        InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        if (is != null) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) > 0) {
                bos.write(buf, 0, n);
                if (bos.size() > 2 * 1024 * 1024) break;
            }
            is.close();
        }
        conn.disconnect();
        return new String(bos.toByteArray(), StandardCharsets.UTF_8);
    }

    private String resolveNeteaseUrl(Track t) throws Exception {
        t.preview = false;
        t.previewEnd = 0;
        t.resolveError = "";
        String rawId = t.id == null ? "" : t.id;
        if (rawId.startsWith("netease:")) rawId = rawId.substring(8);
        if (rawId.isEmpty()) return "";
        String id = URLEncoder.encode(rawId, "UTF-8");
        Map<String, String> h = new HashMap<>();
        h.put("User-Agent", UA);
        h.put("Referer", "https://music.163.com/");
        String nc = cookieFor("netease");
        boolean hasCookie = !nc.isEmpty();
        if (hasCookie) h.put("Cookie", nc);
        String body = httpText("https://music.163.com/api/song/enhance/player/url?id=" + id + "&ids=%5B" + id + "%5D&br=" + t.br, "GET", null, h, 8000);
        JSONObject j = new JSONObject(body);
        JSONArray arr = j.optJSONArray("data");
        if (arr != null && arr.length() > 0) {
            JSONObject item = arr.optJSONObject(0);
            // Android 的 optString 会把 JSON null 读成字符串 "null"，必须先判 isNull
            String u = (item == null || item.isNull("url")) ? "" : item.optString("url", "").trim();
            if (!u.isEmpty() && !"null".equals(u)) {
                boolean trial = item.optJSONObject("freeTrialInfo") != null;
                int fee = item.optInt("fee", 0);
                if (!trial && !hasCookie && fee == 1) trial = true;
                t.preview = trial;
                t.previewEnd = 0;
                if (trial) {
                    JSONObject ft = item.optJSONObject("freeTrialInfo");
                    int end = ft == null ? 0 : ft.optInt("end", 0);
                    t.previewEnd = end > 0 ? end : 30;
                }
                return u;
            }
            // v2.7：拿到空地址时直接给出准确原因，避免回退到已失效的外链后“连跳几首还是无声”
            if (item != null) {
                int code = item.optInt("code", 0);
                int fee = item.optInt("fee", 0);
                if (code == 404 || code == -110 || code == -200 || code == 301 || fee == 1 || fee == 4 || item.optJSONObject("freeTrialInfo") != null) {
                    t.resolveError = "该歌曲需要会员或登录";
                } else {
                    t.resolveError = "该歌曲暂时无法播放";
                }
                Log.w(TAG, "resolve empty url id=" + rawId + " code=" + code + " fee=" + fee + " -> " + t.resolveError);
                return "";
            }
        }
        Log.w(TAG, "resolve no data id=" + rawId + " body=" + body.substring(0, Math.min(200, body.length())));
        return "https://music.163.com/song/media/outer/url?id=" + id + ".mp3";
    }

    private String resolveQQUrl(Track t) throws Exception {
        String mid = (t.mid != null && !t.mid.isEmpty()) ? t.mid : (t.id == null ? "" : t.id);
        if (mid.startsWith("qq:")) mid = mid.substring(3);
        if (mid.isEmpty()) return "";
        String mediaMid = (t.mediaMid != null && !t.mediaMid.isEmpty()) ? t.mediaMid : mid;
        String[][] tiers = t.br >= 320000
                ? new String[][]{{"M800", "mp3"}, {"C400", "m4a"}, {"M500", "mp3"}}
                : (t.br >= 192000 ? new String[][]{{"C400", "m4a"}, {"M500", "mp3"}} : new String[][]{{"M500", "mp3"}});
        JSONArray songmid = new JSONArray();
        JSONArray songtype = new JSONArray();
        JSONArray filename = new JSONArray();
        for (String[] tier : tiers) {
            songmid.put(mid);
            songtype.put(0);
            filename.put(tier[0] + mid + mediaMid + "." + tier[1]);
        }
        String qc = cookieFor("qq");
        String uinStr = qqUin(qc);
        JSONObject param = new JSONObject();
        param.put("guid", "10000");
        param.put("songmid", songmid);
        param.put("songtype", songtype);
        param.put("filename", filename);
        param.put("uin", uinStr.isEmpty() ? "0" : uinStr);
        param.put("loginflag", 1);
        param.put("platform", "20");
        JSONObject req0 = new JSONObject();
        req0.put("module", "vkey.GetVkeyServer");
        req0.put("method", "CgiGetVkey");
        req0.put("param", param);
        JSONObject comm = new JSONObject();
        comm.put("uin", uinStr.isEmpty() ? 0 : Long.parseLong(uinStr));
        comm.put("format", "json");
        comm.put("ct", 24);
        comm.put("cv", 0);
        JSONObject payload = new JSONObject();
        payload.put("req_0", req0);
        payload.put("comm", comm);
        Map<String, String> h = new HashMap<>();
        h.put("User-Agent", DESKTOP_UA);
        h.put("Referer", "https://y.qq.com/");
        h.put("Content-Type", "application/json");
        if (!qc.isEmpty()) h.put("Cookie", qc);
        String body = httpText("https://u.y.qq.com/cgi-bin/musicu.fcg?format=json", "POST", payload.toString(), h, 9000);
        JSONObject j = new JSONObject(body);
        JSONObject r0 = j.optJSONObject("req_0");
        JSONObject data = r0 == null ? null : r0.optJSONObject("data");
        if (data == null) return "";
        JSONArray sips = data.optJSONArray("sip");
        String sip = (sips != null && sips.length() > 0) ? sips.optString(0, "https://aqqmusic.tc.qq.com/") : "https://aqqmusic.tc.qq.com/";
        if (sip.startsWith("http://")) sip = "https://" + sip.substring(7);
        JSONArray infos = data.optJSONArray("midurlinfo");
        if (infos != null) {
            for (int i = 0; i < infos.length(); i++) {
                JSONObject info = infos.optJSONObject(i);
                String purl = info == null ? "" : info.optString("purl", "");
                if (!purl.isEmpty()) return sip + purl;
            }
        }
        return "";
    }

    private String resolveKugouUrl(Track t) throws Exception {
        List<String> hashes = new ArrayList<>();
        if (t.br >= 320000 && t.hqHash != null && !t.hqHash.isEmpty()) hashes.add(t.hqHash);
        if (t.hash != null && !t.hash.isEmpty()) hashes.add(t.hash);
        if (t.id != null && !t.id.isEmpty() && !hashes.contains(t.id)) hashes.add(t.id);
        Map<String, String> h = new HashMap<>();
        h.put("User-Agent", DESKTOP_UA);
        h.put("Referer", "https://m.kugou.com/");
        String kgc = cookieFor("kugou");
        if (!kgc.isEmpty()) h.put("Cookie", kgc);
        for (String hash : hashes) {
            if (hash == null || hash.isEmpty()) continue;
            String body = httpText("https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=" + URLEncoder.encode(hash, "UTF-8"), "GET", null, h, 9000);
            JSONObject j = new JSONObject(body);
            String url = j.optString("url", "");
            if (!url.isEmpty()) return url;
        }
        return "";
    }

    private void markError(String msg) {
        lastError = msg == null ? "播放失败" : msg;
        errorSeq++;
        status = "error";
        stopTicker();
        publishState();
        // v2.7：会员/登录类错误不做静默连跳，保留当前曲目并交由界面提示绑定账号
        if (lastError.contains("会员") || lastError.contains("登录")) {
            main.removeCallbacks(errorAdvance);
            consecutiveErrors = 0;
            return;
        }
        consecutiveErrors++;
        int maxRetry = Math.min(Math.max(queue.size(), 1), 6);
        if (queue.size() > 1 && consecutiveErrors < maxRetry) {
            main.removeCallbacks(errorAdvance);
            main.postDelayed(errorAdvance, 1200);
        }
    }

    private void advanceAfterError() {
        if (!"error".equals(status) || queue.size() <= 1) return;
        int next = (index + 1) % queue.size();
        if (next == index) return;
        playIndex(next);
    }

    private void replayCurrent() {
        MediaPlayer mp = player;
        if (mp == null) {
            playIndex(Math.max(index, 0));
            return;
        }
        try {
            mp.seekTo(0);
            wantPlaying = true;
            requestAudioFocus();
            mp.start();
            applyPlaybackSpeed(mp);
            positionMs = 0;
            status = "playing";
            startTicker();
            publishState();
        } catch (Exception e) {
            playIndex(Math.max(index, 0));
        }
    }

    private void onTrackCompleted() {
        if (sleepAfterTrack) {
            sleepAfterTrack = false;
            sleepAt = 0L;
            main.removeCallbacks(sleepTicker);
            wantPlaying = false;
            status = "ended";
            positionMs = durationMs;
            stopTicker();
            publishState();
            return;
        }
        if (mode == 2) {
            replayCurrent();
            return;
        }
        if (queue.isEmpty()) return;
        int size = queue.size();
        if (mode == 3 && size > 1) {
            int next = index;
            for (int tries = 0; tries < 8 && next == index; tries++) {
                next = (int) (Math.random() * size);
            }
            playIndex(next);
            return;
        }
        int next = index + 1;
        if (next >= size) {
            if (mode == 0) {
                wantPlaying = false;
                status = "ended";
                positionMs = durationMs;
                stopTicker();
                publishState();
                return;
            }
            next = 0;
        }
        playIndex(next);
    }

    private void nextTrack(boolean fromUser) {
        if (queue.isEmpty()) return;
        int size = queue.size();
        if (!fromUser && mode == 2) {
            replayCurrent();
            return;
        }
        if (mode == 3 && size > 1) {
            int next = index;
            for (int tries = 0; tries < 8 && next == index; tries++) {
                next = (int) (Math.random() * size);
            }
            playIndex(next);
            return;
        }
        int next = index + 1;
        if (next >= size) next = 0;
        playIndex(next);
    }

    private void previousTrack(boolean fromUser) {
        if (queue.isEmpty()) return;
        if (fromUser && positionMs > 3500) {
            seekTo(0);
            return;
        }
        int size = queue.size();
        if (mode == 3 && size > 1) {
            int prev = index;
            for (int tries = 0; tries < 8 && prev == index; tries++) {
                prev = (int) (Math.random() * size);
            }
            playIndex(prev);
            return;
        }
        int prev = index - 1;
        if (prev < 0) prev = size - 1;
        playIndex(prev);
    }

    private void togglePlayback() {
        if ("playing".equals(status) || "preparing".equals(status)) {
            pausePlayback();
        } else {
            resumePlayback();
        }
    }

    private void resumePlayback() {
        if (queue.isEmpty()) return;
        if ("ended".equals(status)) {
            playIndex(mode == 0 ? 0 : Math.max(index, 0));
            return;
        }
        if ("error".equals(status)) {
            playIndex(Math.max(index, 0));
            return;
        }
        wantPlaying = true;
        AudioEngine eng = audioEngine;
        if (eng != null) {
            if ("paused".equals(status)) {
                status = "preparing";
                publishState();
                try {
                    requestAudioFocus();
                    eng.setVolume(1f);
                    eng.resume();
                    status = "playing";
                    startTicker();
                } catch (Exception e) {
                    markError("无法恢复播放");
                    return;
                }
                publishState();
            }
            return;
        }
        MediaPlayer mp = player;
        if (mp == null) {
            playIndex(Math.max(index, 0));
            return;
        }
        if ("paused".equals(status)) {
            status = "preparing";
            publishState();
            try {
                // 尚未 prepare 完成时，onPrepared 会自动按 wantPlaying 启动
                try {
                    if (mp.getDuration() > 0) {
                        requestAudioFocus();
                        mp.start();
                        applyPlaybackSpeed(mp);
                        status = "playing";
                        startTicker();
                    }
                } catch (IllegalStateException notReady) {
                    status = "paused";
                }
            } catch (Exception e) {
                markError("无法恢复播放");
            }
            publishState();
        }
    }

    private void pausePlayback() {
        wantPlaying = false;
        AudioEngine eng = audioEngine;
        if (eng != null) {
            if ("playing".equals(status)) {
                positionMs = Math.max(0, (long) (eng.positionSeconds() * 1000.0));
                try { eng.pause(); } catch (Exception ignored) {
                }
            }
            if ("playing".equals(status) || "preparing".equals(status)) {
                status = "paused";
                stopTicker();
                publishState();
            }
            return;
        }
        MediaPlayer mp = player;
        if (mp != null && "playing".equals(status)) {
            try {
                positionMs = Math.max(0, mp.getCurrentPosition());
                mp.pause();
            } catch (Exception ignored) {
            }
        }
        if ("playing".equals(status) || "preparing".equals(status)) {
            status = "paused";
            stopTicker();
            publishState();
        }
    }

    private void seekTo(int ms) {
        if (queue.isEmpty()) return;
        long d = durationMs;
        if (ms < 0) ms = 0;
        if (d > 0 && ms > d) ms = (int) d;
        positionMs = ms;
        AudioEngine eng = audioEngine;
        if (eng != null && ("playing".equals(status) || "paused".equals(status) || "preparing".equals(status))) {
            try {
                eng.seekTo((long) ms * 1000L);
                if ("ended".equals(status) && ms < durationMs) status = "paused";
            } catch (Exception ignored) {
            }
            publishState();
            return;
        }
        MediaPlayer mp = player;
        if (mp != null && ("playing".equals(status) || "paused".equals(status))) {
            try {
                mp.seekTo(ms);
            } catch (Exception ignored) {
            }
        }
        if ("ended".equals(status) && ms < durationMs) {
            status = "paused";
        }
        publishState();
    }

    private void stopPlayback() {
        resolveToken++;
        main.removeCallbacks(ticker);
        main.removeCallbacks(errorAdvance);
        main.removeCallbacks(sleepTicker);
        sleepAt = 0L;
        sleepAfterTrack = false;
        wantPlaying = false;
        releasePlayer();
        queue.clear();
        index = -1;
        trackId = "";
        positionMs = 0;
        durationMs = 0;
        status = "idle";
        lastError = "";
        metadataDirty = true;
        metaTrackId = "";
        coverBitmap = null;
        coverKey = "";
        coverLoadingKey = "";
        abandonFocus();
        if (session != null) {
            try {
                session.setActive(false);
            } catch (Exception ignored) {
            }
        }
        if (isForeground) {
            try {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } catch (Exception ignored) {
            }
            isForeground = false;
        }
        try {
            FairyWidgetProvider.sync(this, "idle", "", "", "", "", "", null, 0, 0);
        } catch (Exception ignored) {
        }
        stopSelf();
    }

    private void releasePlayer() {
        releaseFxEffects();
        AudioEngine eng = audioEngine;
        audioEngine = null;
        if (eng != null) {
            try { eng.stop(); } catch (Exception ignored) {
            }
            try { eng.close(); } catch (Exception ignored) {
            }
        }
        ParcelFileDescriptor pfd = localPfd;
        localPfd = null;
        if (pfd != null) {
            try { pfd.close(); } catch (Exception ignored) {
            }
        }
        java.io.File link = localLinkFile;
        localLinkFile = null;
        if (link != null) {
            try { java.nio.file.Files.deleteIfExists(link.toPath()); } catch (Exception ignored) {
            }
        }
        MediaPlayer mp = player;
        player = null;
        if (mp != null) {
            try {
                mp.reset();
            } catch (Exception ignored) {
            }
            try {
                mp.release();
            } catch (Exception ignored) {
            }
        }
    }

    private void startTicker() {
        main.removeCallbacks(ticker);
        tickCount = 0;
        main.postDelayed(ticker, 250);
    }

    private void stopTicker() {
        main.removeCallbacks(ticker);
    }

    private void requestAudioFocus() {
        if (audioManager == null) return;
        try {
            if (focusRequest == null) {
                AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                        .build();
                focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                        .setAudioAttributes(attrs)
                        .setOnAudioFocusChangeListener(focus -> {
                            if (focus == AudioManager.AUDIOFOCUS_LOSS) {
                                if ("playing".equals(status)) {
                                    resumeAfterFocus = false;
                                    pausePlayback();
                                }
                            } else if (focus == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
                                if ("playing".equals(status)) {
                                    resumeAfterFocus = true;
                                    pausePlayback();
                                }
                            } else if (focus == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) {
                                AudioEngine eng = audioEngine;
                                if (eng != null) {
                                    try { eng.setVolume(0.25f); } catch (Exception ignored) {
                                    }
                                }
                                MediaPlayer mp = player;
                                if (mp != null) {
                                    try {
                                        mp.setVolume(0.25f, 0.25f);
                                    } catch (Exception ignored) {
                                    }
                                }
                            } else if (focus == AudioManager.AUDIOFOCUS_GAIN) {
                                AudioEngine eng = audioEngine;
                                if (eng != null) {
                                    try { eng.setVolume(1f); } catch (Exception ignored) {
                                    }
                                }
                                MediaPlayer mp = player;
                                if (mp != null) {
                                    try {
                                        mp.setVolume(1f, 1f);
                                    } catch (Exception ignored) {
                                    }
                                }
                                if (resumeAfterFocus) {
                                    resumeAfterFocus = false;
                                    if ("paused".equals(status)) {
                                        // 被音频焦点暂时打断的播放，拿到焦点后自动恢复
                                        wantPlaying = true;
                                        resumePlayback();
                                    }
                                }
                            }
                        })
                        .build();
            }
            audioManager.requestAudioFocus(focusRequest);
        } catch (Exception ignored) {
        }
    }

    private void abandonFocus() {
        if (audioManager != null && focusRequest != null) {
            try {
                audioManager.abandonAudioFocusRequest(focusRequest);
            } catch (Exception ignored) {
            }
        }
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, getString(R.string.channel_name), NotificationManager.IMPORTANCE_LOW);
            ch.setDescription(getString(R.string.channel_desc));
            ch.setShowBadge(false);
            ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            ch.enableVibration(false);
            ch.setSound(null, null);
            nm.createNotificationChannel(ch);
        }
    }

    private PendingIntent serviceIntent(String action, int requestCode) {
        Intent i = new Intent(this, PlaybackService.class).setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getService(this, requestCode, i, flags);
    }

    private PendingIntent contentIntent() {
        Intent i = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (i == null) i = new Intent(this, MainActivity.class);
        i.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(this, 20, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private Bitmap downloadCover(String urlStr) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(4500);
            conn.setReadTimeout(5500);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", UA);
            conn.setRequestProperty("Referer", "https://music.163.com/");
            if (conn.getResponseCode() < 200 || conn.getResponseCode() >= 300) return null;
            InputStream is = conn.getInputStream();
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            int total = 0;
            while ((n = is.read(buf)) > 0) {
                total += n;
                if (total > 1200 * 1024) break;
                bos.write(buf, 0, n);
            }
            is.close();
            byte[] data = bos.toByteArray();
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(data, 0, data.length, bounds);
            int w = bounds.outWidth, h = bounds.outHeight;
            if (w <= 0 || h <= 0) return null;
            int sample = 1;
            while (w / (sample * 2) >= 320 && h / (sample * 2) >= 320) sample *= 2;
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inSampleSize = sample;
            Bitmap bmp = BitmapFactory.decodeByteArray(data, 0, data.length, opts);
            if (bmp == null) return null;
            int bw = bmp.getWidth(), bh = bmp.getHeight();
            int max = Math.max(bw, bh);
            if (max > 360) {
                float scale = 360f / max;
                Bitmap scaled = Bitmap.createScaledBitmap(bmp, Math.max(1, Math.round(bw * scale)), Math.max(1, Math.round(bh * scale)), true);
                if (scaled != bmp) bmp.recycle();
                bmp = scaled;
            }
            return bmp;
        } catch (Throwable t) {
            return null;
        } finally {
            if (conn != null) {
                try {
                    conn.disconnect();
                } catch (Exception ignored) {
                }
            }
        }
    }

    private void loadCoverForTrack(final Track t) {
        String url = t == null || t.cover == null ? "" : t.cover.trim();
        if (url.isEmpty()) {
            coverLoadingKey = "";
            return;
        }
        if (url.startsWith("http://")) url = "https://" + url.substring(7);
        if (url.contains("music.126.net") && !url.contains("param=")) {
            url += (url.contains("?") ? "&" : "?") + "param=320y320";
        }
        final String key = url;
        if (key.equals(coverKey) || key.equals(coverLoadingKey)) return;
        coverLoadingKey = key;
        final String forTrack = trackId;
        Thread th = new Thread(() -> {
            final Bitmap bmp = downloadCover(key);
            main.post(() -> {
                if (!key.equals(coverLoadingKey)) return;
                coverLoadingKey = "";
                if (bmp == null || !forTrack.equals(trackId)) return;
                coverKey = key;
                coverBitmap = bmp;
                metadataDirty = true;
                publishState();
            });
        }, "fairy-cover");
        th.setDaemon(true);
        th.start();
    }

    private Notification buildNotification() {
        String title = "Fairy Music";
        String text = "选择一首歌开始播放";
        Track t = currentTrack();
        if (t != null) {
            title = t.title == null || t.title.isEmpty() ? "未知歌曲" : t.title;
            text = (t.artist == null || t.artist.isEmpty() ? "未知歌手" : t.artist);
            if (t.album != null && !t.album.isEmpty()) text += " · " + t.album;
        }
        boolean playing = "playing".equals(status) || "preparing".equals(status);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        b.setSmallIcon(R.drawable.ic_stat_music)
                .setContentTitle(title)
                .setContentText(text)
                .setContentIntent(contentIntent())
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setOngoing(playing)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setCategory(Notification.CATEGORY_TRANSPORT)
                .setColor(Color.parseColor("#FF4D6D"))
                .addAction(new Notification.Action.Builder(R.drawable.ic_notif_prev, "上一首", serviceIntent(ACTION_PREV, 1)).build())
                .addAction(new Notification.Action.Builder(playing ? R.drawable.ic_notif_pause : R.drawable.ic_notif_play, playing ? "暂停" : "播放", serviceIntent(ACTION_TOGGLE, 2)).build())
                .addAction(new Notification.Action.Builder(R.drawable.ic_notif_next, "下一首", serviceIntent(ACTION_NEXT, 3)).build());
        if (coverBitmap != null && !coverBitmap.isRecycled()) b.setLargeIcon(coverBitmap);
        if (session != null) {
            b.setStyle(new Notification.MediaStyle()
                    .setMediaSession(session.getSessionToken())
                    .setShowActionsInCompactView(0, 1, 2));
        }
        return b.build();
    }

    private void startAsForeground() {
        try {
            Notification n = buildNotification();
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIF_ID, n);
            }
            isForeground = true;
        } catch (Exception e) {
            Log.w(TAG, "startForeground failed", e);
            try {
                startForeground(NOTIF_ID, buildNotification());
                isForeground = true;
            } catch (Exception ignored) {
            }
        }
    }

    private void publishState() {
        updateMediaSession();
        if (isForeground) {
            try {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) nm.notify(NOTIF_ID, buildNotification());
            } catch (Exception ignored) {
            }
        }
        syncWidget();
    }

    private void syncWidget() {
        try {
            Track t = currentTrack();
            FairyWidgetProvider.sync(
                    this,
                    status,
                    t == null ? "" : t.id,
                    t == null ? "" : t.title,
                    t == null ? "" : t.artist,
                    t == null ? "" : t.album,
                    t == null ? "" : t.cover,
                    coverBitmap,
                    positionMs,
                    durationMs
            );
        } catch (Exception ignored) {
        }
    }

    private void updateMediaSession() {
        if (session == null) return;
        try {
            Track t = currentTrack();
            long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
                    | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                    | PlaybackState.ACTION_SEEK_TO | PlaybackState.ACTION_STOP;
            int st;
            float speed = 0f;
            switch (status) {
                case "preparing":
                    st = PlaybackState.STATE_BUFFERING;
                    break;
                case "playing":
                    st = PlaybackState.STATE_PLAYING;
                    speed = 1f;
                    break;
                case "paused":
                    st = PlaybackState.STATE_PAUSED;
                    break;
                case "ended":
                    st = PlaybackState.STATE_STOPPED;
                    break;
                case "error":
                    st = PlaybackState.STATE_ERROR;
                    break;
                default:
                    st = PlaybackState.STATE_NONE;
                    break;
            }
            PlaybackState.Builder pb = new PlaybackState.Builder()
                    .setActions(actions)
                    .setState(st, positionMs, speed);
            if ("error".equals(status)) pb.setErrorMessage(lastError == null ? "播放失败" : lastError);
            session.setPlaybackState(pb.build());
            if (t != null && (metadataDirty || !trackId.equals(metaTrackId))) {
                MediaMetadata.Builder mb = new MediaMetadata.Builder()
                        .putString(MediaMetadata.METADATA_KEY_TITLE, t.title)
                        .putString(MediaMetadata.METADATA_KEY_ARTIST, t.artist)
                        .putString(MediaMetadata.METADATA_KEY_ALBUM, t.album)
                        .putLong(MediaMetadata.METADATA_KEY_DURATION, durationMs);
                if (coverBitmap != null && !coverBitmap.isRecycled()) {
                    mb.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, coverBitmap);
                } else if (t.cover != null && !t.cover.isEmpty()) {
                    mb.putString(MediaMetadata.METADATA_KEY_ALBUM_ART_URI, t.cover);
                }
                session.setMetadata(mb.build());
                metaTrackId = trackId;
                metadataDirty = false;
            }
        } catch (Exception ignored) {
        }
    }

    private Track currentTrack() {
        if (index < 0 || index >= queue.size()) return null;
        return queue.get(index);
    }

    @Override
    public void onDestroy() {
        main.removeCallbacks(ticker);
        main.removeCallbacks(errorAdvance);
        main.removeCallbacks(sleepTicker);
        releaseFxEffects();
        try {
            unregisterReceiver(noisyReceiver);
        } catch (Exception ignored) {
        }
        abandonFocus();
        releasePlayer();
        if (session != null) {
            try {
                session.release();
            } catch (Exception ignored) {
            }
        }
        if (instance == this) instance = null;
        super.onDestroy();
    }

    // ======================= 供 WebView 桥调用的静态入口 =======================

    public static void playQueue(Context ctx, String queueJson, int index, int mode) {
        Intent i = new Intent(ctx, PlaybackService.class).setAction(ACTION_PLAY_QUEUE);
        i.putExtra("queue", queueJson);
        i.putExtra("index", index);
        i.putExtra("mode", mode);
        if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
        else ctx.startService(i);
    }

    public static void setQueue(Context ctx, String queueJson, int index, int mode) {
        Intent i = new Intent(ctx, PlaybackService.class).setAction(ACTION_SET_QUEUE);
        i.putExtra("queue", queueJson);
        i.putExtra("index", index);
        i.putExtra("mode", mode);
        try {
            ctx.startService(i);
        } catch (Exception ignored) {
        }
    }

    public static boolean isAlive() {
        return instance != null;
    }

    public static void control(Context ctx, String action, long value) {
        Intent i = new Intent(ctx, PlaybackService.class);
        switch (action == null ? "" : action) {
            case "toggle":
                i.setAction(ACTION_TOGGLE);
                break;
            case "play":
                i.setAction(ACTION_PLAY);
                break;
            case "pause":
                i.setAction(ACTION_PAUSE);
                break;
            case "next":
                i.setAction(ACTION_NEXT);
                break;
            case "prev":
                i.setAction(ACTION_PREV);
                break;
            case "seek":
                i.setAction(ACTION_SEEK);
                i.putExtra("ms", (int) value);
                break;
            case "mode":
                i.setAction(ACTION_MODE);
                i.putExtra("mode", (int) value);
                break;
            case "speed":
                i.setAction(ACTION_SPEED);
                i.putExtra("value", value);
                break;
            case "sleep":
                i.setAction(ACTION_SLEEP);
                i.putExtra("value", value);
                break;
            case "stop":
                i.setAction(ACTION_STOP);
                break;
            default:
                return;
        }
        try {
            ctx.startService(i);
        } catch (Exception ignored) {
        }
    }

    public static String getStateJson() {
        PlaybackService s = instance;
        if (s == null) {
            return "{\"status\":\"idle\",\"index\":-1,\"mode\":1,\"speed\":1.0,\"position\":0,\"duration\":0,\"queueSize\":0,\"errorSeq\":0,\"lastError\":\"\",\"trackId\":\"\",\"preview\":false,\"previewEnd\":0,\"sleepAt\":0,\"sleepEnd\":false}";
        }
        try {
            JSONObject o = new JSONObject();
            o.put("status", s.status);
            o.put("index", s.index);
            o.put("mode", s.mode);
            o.put("speed", s.playbackSpeed);
            o.put("position", s.positionMs);
            o.put("duration", s.durationMs);
            o.put("queueSize", s.queue.size());
            o.put("errorSeq", s.errorSeq);
            o.put("lastError", s.lastError == null ? "" : s.lastError);
            o.put("trackId", s.trackId == null ? "" : s.trackId);
            o.put("preview", s.previewMode);
            o.put("previewEnd", s.previewMode ? s.previewEndSec : 0);
            o.put("title", s.currentTrack() == null ? "" : s.currentTrack().title);
            o.put("artist", s.currentTrack() == null ? "" : s.currentTrack().artist);
            o.put("sleepAt", s.sleepAt);
            o.put("sleepEnd", s.sleepAfterTrack);
            return o.toString();
        } catch (Exception e) {
            return "{\"status\":\"idle\",\"index\":-1,\"mode\":1,\"speed\":1.0,\"position\":0,\"duration\":0,\"queueSize\":0,\"sleepAt\":0,\"sleepEnd\":false}";
        }
    }

    // ======================= 系统音效（均衡器 / 低音 / 环绕 / 响度） =======================

    private static int clampFx(int v, int min, int max) {
        return Math.max(min, Math.min(max, v));
    }

    private static int[] fitLevels(int[] src, int n) {
        int[] out = new int[Math.max(0, n)];
        if (n <= 0) return out;
        if (src == null || src.length == 0) return out;
        if (src.length == 1) {
            for (int i = 0; i < n; i++) out[i] = clampFx(src[0], -100, 100);
            return out;
        }
        if (src.length == n) {
            for (int i = 0; i < n; i++) out[i] = clampFx(src[i], -100, 100);
            return out;
        }
        for (int i = 0; i < n; i++) {
            double pos = n == 1 ? 0 : (double) i * (src.length - 1) / (n - 1);
            int lo = (int) Math.floor(pos);
            int hi = Math.min(src.length - 1, lo + 1);
            double f = pos - lo;
            out[i] = clampFx((int) Math.round(src[lo] * (1 - f) + src[hi] * f), -100, 100);
        }
        return out;
    }

    private static int[] parseFxLevels(String s, int count) {
        int n = Math.max(1, Math.min(FX_MAX_BANDS, count));
        int[] out = new int[n];
        if (s == null || s.isEmpty()) return out;
        String[] parts = s.split(",");
        for (int i = 0; i < n && i < parts.length; i++) {
            try {
                out[i] = clampFx(Integer.parseInt(parts[i].trim()), -100, 100);
            } catch (Exception ignored) {
                out[i] = 0;
            }
        }
        return out;
    }

    private static String joinFxLevels(int[] levels) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < levels.length; i++) {
            if (i > 0) sb.append(',');
            sb.append(clampFx(levels[i], -100, 100));
        }
        return sb.toString();
    }

    private static JSONArray toJsonArray(int[] values) {
        JSONArray arr = new JSONArray();
        for (int v : values) arr.put(v);
        return arr;
    }

    private void releaseFxEffects() {
        if (fxEq != null) {
            try { fxEq.release(); } catch (Throwable ignored) {}
            fxEq = null;
        }
        if (fxBass != null) {
            try { fxBass.release(); } catch (Throwable ignored) {}
            fxBass = null;
        }
        if (fxVirtual != null) {
            try { fxVirtual.release(); } catch (Throwable ignored) {}
            fxVirtual = null;
        }
        if (fxLoudness != null) {
            try { fxLoudness.release(); } catch (Throwable ignored) {}
            fxLoudness = null;
        }
        fxSessionId = 0;
    }

    private void setupFxForPlayer(int sessionId) {
        releaseFxEffects();
        fxSessionId = sessionId;
        try { fxEq = new Equalizer(2, sessionId); } catch (Throwable t) { fxEq = null; }
        try { fxBass = new BassBoost(3, sessionId); } catch (Throwable t) { fxBass = null; }
        try { fxVirtual = new Virtualizer(4, sessionId); } catch (Throwable t) { fxVirtual = null; }
        try { fxLoudness = new LoudnessEnhancer(sessionId); } catch (Throwable t) { fxLoudness = null; }
        applyFx();
    }

    private void applyFx() {
        SharedPreferences sp = getSharedPreferences(FX_PREFS, MODE_PRIVATE);
        boolean enabled = sp.getBoolean("enabled", false);
        int bass = clampFx(sp.getInt("bass", 0), 0, 100);
        int virtual = clampFx(sp.getInt("virtual", 0), 0, 100);
        int loud = clampFx(sp.getInt("loud", 0), 0, 100);

        if (fxEq != null) {
            try {
                if (!enabled) {
                    fxEq.setEnabled(false);
                } else {
                    short[] range = fxEq.getBandLevelRange();
                    short bands = fxEq.getNumberOfBands();
                    int count = Math.min(bands, FX_MAX_BANDS);
                    int[] levels = fitLevels(parseFxLevels(sp.getString("levels", ""), sp.getInt("bandCount", 5)), count);
                    short min = range[0], max = range[1];
                    for (short i = 0; i < count; i++) {
                        int mb = Math.round(min + (levels[i] + 100) / 200f * (max - min));
                        fxEq.setBandLevel(i, (short) clampFx(mb, min, max));
                    }
                    fxEq.setEnabled(true);
                }
            } catch (Throwable ignored) {
            }
        }
        if (fxBass != null) {
            try {
                if (enabled && bass > 0) {
                    fxBass.setStrength((short) clampFx(Math.round(bass * 10f), 0, 1000));
                    fxBass.setEnabled(true);
                } else {
                    fxBass.setEnabled(false);
                }
            } catch (Throwable ignored) {
            }
        }
        if (fxVirtual != null) {
            try {
                if (enabled && virtual > 0) {
                    fxVirtual.setStrength((short) clampFx(Math.round(virtual * 10f), 0, 1000));
                    fxVirtual.setEnabled(true);
                } else {
                    fxVirtual.setEnabled(false);
                }
            } catch (Throwable ignored) {
            }
        }
        if (fxLoudness != null) {
            try {
                if (enabled && loud > 0) {
                    fxLoudness.setTargetGain(clampFx(loud * 15, 0, 1500));
                    fxLoudness.setEnabled(true);
                } else {
                    fxLoudness.setEnabled(false);
                }
            } catch (Throwable ignored) {
            }
        }
    }

    public static String getFxStateJson(Context ctx) {
        JSONObject o = new JSONObject();
        Equalizer probe = null;
        try {
            int bandCount = 5;
            JSONArray freqs = new JSONArray();
            int minLevel = -1500, maxLevel = 1500;
            boolean available = true;
            boolean got = false;
            PlaybackService s = instance;
            if (s != null && s.fxEq != null) {
                try {
                    short bands = s.fxEq.getNumberOfBands();
                    bandCount = Math.max(1, Math.min(FX_MAX_BANDS, bands));
                    for (short i = 0; i < bandCount; i++) freqs.put(s.fxEq.getCenterFreq(i) / 1000);
                    short[] range = s.fxEq.getBandLevelRange();
                    minLevel = range[0];
                    maxLevel = range[1];
                    got = true;
                } catch (Throwable ignored) {
                }
            }
            if (!got) {
                try {
                    probe = new Equalizer(0, 0);
                    short bands = probe.getNumberOfBands();
                    bandCount = Math.max(1, Math.min(FX_MAX_BANDS, bands));
                    for (short i = 0; i < bandCount; i++) freqs.put(probe.getCenterFreq(i) / 1000);
                    short[] range = probe.getBandLevelRange();
                    minLevel = range[0];
                    maxLevel = range[1];
                } catch (Throwable t) {
                    available = false;
                    for (int i = 0; i < FX_BASE_LEVELS_5.length; i++) freqs.put(FX_BASE_LEVELS_5[i]);
                    bandCount = FX_BASE_LEVELS_5.length;
                }
            }
            if (probe != null) {
                try { probe.release(); } catch (Throwable ignored) {}
            }
            o.put("available", available);
            o.put("bandCount", bandCount);
            o.put("freqs", freqs);
            o.put("minLevel", minLevel);
            o.put("maxLevel", maxLevel);

            SharedPreferences sp = ctx.getSharedPreferences(FX_PREFS, Context.MODE_PRIVATE);
            o.put("enabled", sp.getBoolean("enabled", false));
            o.put("preset", sp.getString("preset", "custom"));
            o.put("bass", clampFx(sp.getInt("bass", 0), 0, 100));
            o.put("virtual", clampFx(sp.getInt("virtual", 0), 0, 100));
            o.put("loud", clampFx(sp.getInt("loud", 0), 0, 100));
            int storedCount = sp.getInt("bandCount", FX_BASE_LEVELS_5.length);
            int[] levels = fitLevels(parseFxLevels(sp.getString("levels", ""), storedCount), bandCount);
            o.put("levels", toJsonArray(levels));

            JSONArray presets = new JSONArray();
            for (int i = 0; i < FX_PRESET_IDS.length; i++) {
                JSONObject pr = new JSONObject();
                pr.put("id", FX_PRESET_IDS[i]);
                pr.put("name", FX_PRESET_NAMES[i]);
                pr.put("levels", toJsonArray(fitLevels(FX_PRESET_LEVELS[i], bandCount)));
                presets.put(pr);
            }
            o.put("presets", presets);
        } catch (Throwable t) {
            try {
                o.put("available", false);
            } catch (Exception ignored) {
            }
        }
        return o.toString();
    }

    public static String setFxConfig(Context ctx, JSONObject cfg) {
        try {
            SharedPreferences sp = ctx.getSharedPreferences(FX_PREFS, Context.MODE_PRIVATE);
            SharedPreferences.Editor ed = sp.edit();
            if (cfg != null) {
                if (cfg.has("enabled")) ed.putBoolean("enabled", cfg.optBoolean("enabled", false));
                if (cfg.has("preset")) ed.putString("preset", cfg.optString("preset", "custom"));
                if (cfg.has("bass")) ed.putInt("bass", clampFx(cfg.optInt("bass", 0), 0, 100));
                if (cfg.has("virtual")) ed.putInt("virtual", clampFx(cfg.optInt("virtual", 0), 0, 100));
                if (cfg.has("loud")) ed.putInt("loud", clampFx(cfg.optInt("loud", 0), 0, 100));
                JSONArray arr = cfg.optJSONArray("levels");
                if (arr != null) {
                    int n = Math.max(1, Math.min(FX_MAX_BANDS, arr.length()));
                    int[] lv = new int[n];
                    for (int i = 0; i < n; i++) lv[i] = clampFx(arr.optInt(i, 0), -100, 100);
                    ed.putInt("bandCount", n);
                    ed.putString("levels", joinFxLevels(lv));
                }
            }
            ed.apply();
            PlaybackService s = instance;
            if (s != null) {
                if (Looper.myLooper() == Looper.getMainLooper()) s.applyFx();
                else s.main.post(s::applyFx);
            }
        } catch (Throwable ignored) {
        }
        return getFxStateJson(ctx);
    }
}