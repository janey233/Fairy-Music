package com.fairy.music;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioPlaybackCaptureConfiguration;
import android.media.AudioRecord;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Process;
import android.util.Log;

import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;

/**
 * v2.4：一起听房主音频采集服务。
 *
 * 仅在自己播放音乐时工作：通过 Android 10+ 的 AudioPlaybackCapture 采集本应用 MediaPlayer
 * 输出（48kHz PCM 16bit），并通过 127.0.0.1 上的本地 HTTP 流推送给 WebView 中的 WebAudio，
 * 再由 WebRTC 转发给房间听众。服务使用 mediaProjection 前台服务类型以满足 Android 14/15 的限制。
 */
public class TogetherCaptureService extends Service {
    private static final String TAG = "FairyTogetherCap";
    public static final String ACTION_START = "com.fairy.music.together.CAPTURE_START";
    public static final String ACTION_STOP = "com.fairy.music.together.CAPTURE_STOP";
    public static final String EXTRA_RESULT_CODE = "resultCode";
    public static final String EXTRA_DATA = "data";
    private static final String CHANNEL_ID = "fairy_together_capture";
    private static final int NOTIF_ID = 4202;
    private static final int SAMPLE_RATE = 48000;
    private static final int FRAMES_PER_READ = 960; // 20ms

    public interface Listener {
        void onReady(int port);
        void onError(String message);
        void onStopped();
    }

    private static volatile Listener sListener;
    private static volatile int sPort = 0;
    private static volatile boolean sRunning = false;

    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile boolean capturing = false;
    private volatile int captureChannels = 2;
    private MediaProjection projection;
    private AudioRecord record;
    private Thread acceptThread;
    private Thread captureThread;
    private ServerSocket server;
    private final CopyOnWriteArrayList<Client> clients = new CopyOnWriteArrayList<>();

    public static void setListener(Listener l) {
        sListener = l;
    }

    public static boolean isRunning() {
        return sRunning;
    }

    public static int getPort() {
        return sPort;
    }

    public static void start(Context ctx, int resultCode, Intent data) {
        if (ctx == null || data == null) return;
        try {
            Intent i = new Intent(ctx, TogetherCaptureService.class)
                    .setAction(ACTION_START)
                    .putExtra(EXTRA_RESULT_CODE, resultCode)
                    .putExtra(EXTRA_DATA, data);
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
            else ctx.startService(i);
        } catch (Exception e) {
            Log.w(TAG, "start failed", e);
        }
    }

    public static void stopCapture(Context ctx) {
        if (ctx == null) return;
        try {
            ctx.stopService(new Intent(ctx, TogetherCaptureService.class));
        } catch (Exception ignored) {
        }
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void notifyError(String msg) {
        final Listener l = sListener;
        if (l != null) main.post(() -> l.onError(msg == null ? "音频采集失败" : msg));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) return START_NOT_STICKY;
        if (ACTION_STOP.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (Build.VERSION.SDK_INT < 29) {
            notifyError("手机端当房主需要 Android 10 及以上系统");
            stopSelf();
            return START_NOT_STICKY;
        }
        try {
            Notification n = buildNotification();
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
            } else {
                startForeground(NOTIF_ID, n);
            }
        } catch (Throwable t) {
            Log.w(TAG, "startForeground failed", t);
            notifyError("无法启动音频共享前台服务");
            stopSelf();
            return START_NOT_STICKY;
        }
        int resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, 0);
        Intent data;
        try {
            data = intent.getParcelableExtra(EXTRA_DATA);
        } catch (Exception e) {
            data = null;
        }
        if (data == null) {
            notifyError("未获得音频共享授权");
            stopSelf();
            return START_NOT_STICKY;
        }
        stopInternal(false);
        try {
            MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
            if (mpm == null) throw new IllegalStateException("系统不支持音频共享");
            final MediaProjection mp = mpm.getMediaProjection(resultCode, data);
            if (mp == null) throw new IllegalStateException("音频共享授权已失效，请重试");
            projection = mp;
            try {
                mp.registerCallback(new MediaProjection.Callback() {
                    @Override
                    public void onStop() {
                        Log.d(TAG, "MediaProjection stopped by system");
                        main.post(() -> {
                            if (projection == mp) stopSelf();
                        });
                    }
                }, main);
            } catch (Throwable t) {
                Log.w(TAG, "registerCallback failed", t);
            }
            startServer(mp);
        } catch (Throwable t) {
            Log.w(TAG, "capture init failed", t);
            notifyError(t.getMessage() == null ? "启动音频采集失败" : ("启动音频采集失败：" + t.getMessage()));
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    private Notification buildNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null && Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL_ID) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "一起听音频共享", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("在「一起听」房间中共享本机正在播放的歌曲声音");
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) piFlags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, piFlags);
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) b = new Notification.Builder(this, CHANNEL_ID);
        else b = new Notification.Builder(this);
        b.setSmallIcon(R.drawable.ic_stat_music)
                .setContentTitle("Fairy Music · 一起听")
                .setContentText("正在共享本机播放的声音")
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(pi);
        if (Build.VERSION.SDK_INT >= 21) b.setCategory(Notification.CATEGORY_SERVICE);
        return b.build();
    }

    private void startServer(final MediaProjection mp) throws Exception {
        ServerSocket ss = new ServerSocket(0, 4, InetAddress.getByName("127.0.0.1"));
        server = ss;
        sPort = ss.getLocalPort();
        startCapture(mp);
        sRunning = true;
        final int port = sPort;
        final Listener l = sListener;
        if (l != null) main.post(() -> {
            if (sListener == l) l.onReady(port);
        });
        acceptThread = new Thread(() -> acceptLoop(ss), "fairy-cap-accept");
        acceptThread.setDaemon(true);
        acceptThread.start();
    }

    private AudioRecord buildRecord(MediaProjection mp, int channelMask) {
        AudioPlaybackCaptureConfiguration cfg = new AudioPlaybackCaptureConfiguration.Builder(mp)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                .addMatchingUsage(AudioAttributes.USAGE_GAME)
                .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                .build();
        AudioFormat fmt = new AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(SAMPLE_RATE)
                .setChannelMask(channelMask)
                .build();
        int channels = channelMask == AudioFormat.CHANNEL_IN_STEREO ? 2 : 1;
        int min = AudioRecord.getMinBufferSize(SAMPLE_RATE, channelMask, AudioFormat.ENCODING_PCM_16BIT);
        int buf = Math.max(min > 0 ? min : 0, SAMPLE_RATE * channels * 2 / 10); // 至少 100ms 缓冲
        AudioRecord.Builder b = new AudioRecord.Builder()
                .setAudioFormat(fmt)
                .setBufferSizeInBytes(buf);
        if (Build.VERSION.SDK_INT >= 29) b.setAudioPlaybackCaptureConfig(cfg);
        return b.build();
    }

    private void startCapture(MediaProjection mp) {
        Throwable last = null;
        try {
            captureChannels = 2;
            AudioRecord r = buildRecord(mp, AudioFormat.CHANNEL_IN_STEREO);
            if (r.getState() != AudioRecord.STATE_INITIALIZED) {
                r.release();
                throw new IllegalStateException("立体声采集未初始化");
            }
            record = r;
        } catch (Throwable t) {
            last = t;
            record = null;
        }
        if (record == null) {
            try {
                captureChannels = 1;
                AudioRecord r = buildRecord(mp, AudioFormat.CHANNEL_IN_MONO);
                if (r.getState() != AudioRecord.STATE_INITIALIZED) {
                    r.release();
                    throw new IllegalStateException("单声道采集未初始化");
                }
                record = r;
            } catch (Throwable t) {
                last = t;
                record = null;
            }
        }
        if (record == null) {
            throw new IllegalStateException(last != null && last.getMessage() != null ? last.getMessage() : "无法创建音频采集");
        }
        try {
            record.startRecording();
        } catch (Throwable t) {
            record.release();
            record = null;
            throw new IllegalStateException("无法开始采集播放声音");
        }
        capturing = true;
        captureThread = new Thread(this::captureLoop, "fairy-cap-audio");
        captureThread.setDaemon(true);
        captureThread.start();
    }

    private void captureLoop() {
        try {
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO);
        } catch (Throwable ignored) {
        }
        final int ch = captureChannels;
        final short[] pcm = new short[FRAMES_PER_READ * ch];
        final byte[] bytes = new byte[pcm.length * 2];
        while (capturing) {
            AudioRecord r = record;
            if (r == null) break;
            int n = 0;
            try {
                n = r.read(pcm, 0, pcm.length);
            } catch (Throwable t) {
                break;
            }
            if (n <= 0) {
                try {
                    Thread.sleep(4);
                } catch (InterruptedException e) {
                    break;
                }
                continue;
            }
            if (ch == 1) {
                // 单声道回退：上混为双声道输出，保证 WebView 端始终按 16bit 立体声 PCM 解析
                for (int i = 0; i < n; i++) {
                    short v = pcm[i];
                    byte lo = (byte) (v & 0xFF);
                    byte hi = (byte) ((v >> 8) & 0xFF);
                    int o = i * 4;
                    bytes[o] = lo;
                    bytes[o + 1] = hi;
                    bytes[o + 2] = lo;
                    bytes[o + 3] = hi;
                }
                broadcastChunk(bytes, n * 4);
            } else {
                int bl = n * 2;
                for (int i = 0; i < n; i++) {
                    short v = pcm[i];
                    bytes[i * 2] = (byte) (v & 0xFF);
                    bytes[i * 2 + 1] = (byte) ((v >> 8) & 0xFF);
                }
                broadcastChunk(bytes, bl);
            }
        }
    }

    private static final byte[] CRLF = "\r\n".getBytes(StandardCharsets.US_ASCII);

    private void broadcastChunk(byte[] data, int len) {
        if (clients.isEmpty()) return;
        byte[] copy = Arrays.copyOf(data, len);
        for (Client c : clients) {
            if (c.dead) {
                clients.remove(c);
                continue;
            }
            c.offer(copy);
        }
    }

    private void acceptLoop(ServerSocket ss) {
        while (!ss.isClosed()) {
            Socket s;
            try {
                s = ss.accept();
            } catch (Exception e) {
                break;
            }
            try {
                handleClient(s);
            } catch (Exception e) {
                try {
                    s.close();
                } catch (Exception ignored) {
                }
            }
        }
    }

    private void handleClient(Socket s) throws Exception {
        s.setTcpNoDelay(true);
        try {
            s.setSendBufferSize(256 * 1024);
        } catch (Exception ignored) {
        }
        s.setSoTimeout(5000);
        InputStream in = s.getInputStream();
        ByteArrayOutputStream head = new ByteArrayOutputStream();
        int b;
        int last4 = 0;
        while ((b = in.read()) >= 0) {
            head.write(b);
            last4 = ((last4 << 8) | (b & 0xFF));
            if (last4 == 0x0D0A0D0A) break;
            if (head.size() > 8192) break;
        }
        s.setSoTimeout(0);
        String req = new String(head.toByteArray(), StandardCharsets.US_ASCII);
        String first = req.split("\r\n", 2)[0];
        String cors = "Access-Control-Allow-Origin: *\r\n"
                + "Access-Control-Allow-Methods: GET, OPTIONS\r\n"
                + "Access-Control-Allow-Headers: *\r\n"
                + "Access-Control-Allow-Private-Network: true\r\n"
                + "Access-Control-Max-Age: 600\r\n";
        OutputStream os = s.getOutputStream();
        if (first.startsWith("OPTIONS ")) {
            String resp = "HTTP/1.1 204 No Content\r\n" + cors + "Content-Length: 0\r\nConnection: close\r\n\r\n";
            os.write(resp.getBytes(StandardCharsets.US_ASCII));
            os.flush();
            s.close();
            return;
        }
        if (!first.startsWith("GET /capture.pcm")) {
            String resp = "HTTP/1.1 404 Not Found\r\n" + cors + "Content-Length: 0\r\nConnection: close\r\n\r\n";
            os.write(resp.getBytes(StandardCharsets.US_ASCII));
            os.flush();
            s.close();
            return;
        }
        String resp = "HTTP/1.1 200 OK\r\n"
                + "Content-Type: application/octet-stream\r\n"
                + "Transfer-Encoding: chunked\r\n"
                + "Cache-Control: no-store\r\n"
                + cors
                + "Connection: close\r\n\r\n";
        os.write(resp.getBytes(StandardCharsets.US_ASCII));
        os.flush();
        Client c = new Client(s, os);
        clients.add(c);
        c.start();
    }

    private class Client {
        final Socket socket;
        final OutputStream out;
        final ArrayBlockingQueue<byte[]> queue = new ArrayBlockingQueue<>(80);
        volatile boolean dead = false;
        Thread writer;

        Client(Socket s, OutputStream o) {
            socket = s;
            out = new BufferedOutputStream(o, 16384);
        }

        void offer(byte[] data) {
            if (dead) return;
            while (!queue.offer(data)) {
                // 网络/WebView 处理慢时丢弃最旧的 20ms 分片，避免堆积延迟与内存增长
                if (queue.poll() == null) break;
            }
        }

        void start() {
            writer = new Thread(() -> {
                try {
                    while (!dead) {
                        byte[] chunk = queue.poll(1, TimeUnit.SECONDS);
                        if (chunk == null) continue;
                        byte[] header = (Integer.toHexString(chunk.length) + "\r\n").getBytes(StandardCharsets.US_ASCII);
                        out.write(header);
                        out.write(chunk);
                        out.write(CRLF);
                        out.flush();
                    }
                } catch (Exception ignored) {
                }
                close();
            }, "fairy-cap-writer");
            writer.setDaemon(true);
            writer.start();
        }

        void close() {
            if (dead) return;
            dead = true;
            clients.remove(this);
            try {
                socket.close();
            } catch (Exception ignored) {
            }
        }
    }

    private void stopInternal(boolean notify) {
        capturing = false;
        sRunning = false;
        sPort = 0;
        for (Client c : clients) c.close();
        clients.clear();
        try {
            if (server != null) server.close();
        } catch (Exception ignored) {
        }
        server = null;
        AudioRecord r = record;
        record = null;
        if (r != null) {
            try {
                r.stop();
            } catch (Exception ignored) {
            }
            try {
                r.release();
            } catch (Exception ignored) {
            }
        }
        MediaProjection mp = projection;
        projection = null;
        if (mp != null) {
            try {
                mp.stop();
            } catch (Exception ignored) {
            }
        }
        if (notify) {
            final Listener l = sListener;
            if (l != null) main.post(() -> l.onStopped());
        }
    }

    @Override
    public void onDestroy() {
        stopInternal(true);
        try {
            stopForeground(true);
        } catch (Exception ignored) {
        }
        super.onDestroy();
    }
}