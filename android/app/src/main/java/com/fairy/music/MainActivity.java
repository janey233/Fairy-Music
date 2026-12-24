package com.fairy.music;

import android.Manifest;
import android.app.Activity;
import android.app.Dialog;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.media.MediaMetadataRetriever;
import android.media.projection.MediaProjectionManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.view.animation.AccelerateInterpolator;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.OvershootInterpolator;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.math.BigInteger;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.crypto.Cipher;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Fairy Music Android 主界面：全屏 WebView + 原生桥（HTTP / 本地音乐 / 封面 / 播放服务 / 系统栏）。
 * 资源从 https://fairy.local/ 通过 shouldInterceptRequest 提供，保证 localStorage 与安全上下文稳定。
 */
public class MainActivity extends Activity {
    private static final String TAG = "FairyMain";
    private static final String ASSET_HOST = "fairy.local";
    private static final int REQ_AUDIO = 1001;
    private static final int REQ_NOTIF = 1002;
    private static final int REQ_RECORD = 1003;
    private static final int REQ_PROJ = 1004;
    private static final String UA = "Mozilla/5.0 (Linux; Android 14; Fairy Music) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36";

    private FrameLayout root;
    private WebView web;
    private View splash;
    private boolean splashDismissed = false;
    private final ExecutorService io = Executors.newFixedThreadPool(4);
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ConcurrentHashMap<String, String> coverCache = new ConcurrentHashMap<>();
    private volatile String pendingAudioCb = null;
    private volatile String pendingNotifCb = null;
    private volatile String pendingTogetherCb = null;
    /* v2.5：系统栏与导航方式（手势 / 金刚键）自适应 */
    private volatile int insetTop = 0, insetBottom = 0, insetLeft = 0, insetRight = 0, imeInsetBottom = 0;

    private SharedPreferences accountPrefs() {
        return getSharedPreferences("fairy_platform_accounts", MODE_PRIVATE);
    }

    /** Android 10+ 的导航方式：0=三键（金刚键），1=双键，2=全面屏手势。 */
    private int navModeCode() {
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                return Settings.Secure.getInt(getContentResolver(), "navigation_mode", 0);
            }
            int resId = getResources().getIdentifier("config_navBarInteractionMode", "integer", "android");
            if (resId > 0) return getResources().getInteger(resId);
        } catch (Exception ignored) {
        }
        return 0;
    }

    private String navModeName() {
        int code = navModeCode();
        return code >= 2 ? "gesture" : (code == 1 ? "two" : "three");
    }

    private static String platformOfUrl(String url) {
        if (url == null) return "";
        String u = url.toLowerCase(Locale.ROOT);
        if (u.contains("music.163.com") || u.contains(".163.com") || u.contains("126.net")) return "netease";
        if (u.contains("qq.com") || u.contains("gtimg.cn")) return "qq";
        if (u.contains("kugou.com")) return "kugou";
        return "";
    }

    private String platformCookie(String platform) {
        try {
            SharedPreferences p = accountPrefs();
            String raw = p.getString("acct_" + platform, "");
            if (!raw.isEmpty()) {
                JSONObject j = new JSONObject(raw);
                return j.optString("cookie", "");
            }
        } catch (Exception ignored) {
        }
        return "";
    }

    /** 对发往音乐平台的请求自动追加已绑定账号的 Cookie（仅本机使用，不上传）。 */
    private String defaultCookieForUrl(String url) {
        String platform = platformOfUrl(url);
        if (platform.isEmpty()) return "";
        return platformCookie(platform);
    }

    private void installCookieProvider() {
        PlaybackService.setCookieProvider(new PlaybackService.CookieProvider() {
            @Override
            public String cookieFor(String platform) {
                return platformCookie(platform);
            }
        });
    }

    /* v1.4：离线下载（应用专属目录，不申请存储权限；MediaPlayer 可直接播放 file://） */
    private final Object dlLock = new Object();
    private final ConcurrentHashMap<String, DlTask> dlActive = new ConcurrentHashMap<>();

    private static class DlTask {
        String id, uid, songId, title, artist, album, cover, quality, sourceUrl, path, tmpPath;
        long duration, received, total, createdAt;
        volatile String status = "downloading";
        volatile String error = "";
        volatile boolean cancelled = false;

        JSONObject toJson() {
            try {
                JSONObject o = new JSONObject();
                o.put("id", id);
                o.put("uid", uid);
                o.put("songId", songId);
                o.put("title", title);
                o.put("artist", artist);
                o.put("album", album);
                o.put("cover", cover);
                o.put("duration", duration);
                o.put("quality", quality);
                o.put("status", status);
                o.put("received", received);
                o.put("total", total);
                o.put("createdAt", createdAt);
                if (path != null && !path.isEmpty() && "completed".equals(status)) {
                    o.put("path", path);
                    o.put("url", "file://" + path);
                }
                if (error != null && !error.isEmpty()) o.put("error", error);
                return o;
            } catch (Exception e) {
                return new JSONObject();
            }
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // v2.8：手机不再强制竖屏；手机横屏时与平板横屏一样自动进入「横屏模式」。
        // 使用 SENSOR 跟随重力传感器：即使系统关闭了自动旋转，只要手机横过来也会切到横屏模式；
        // 竖回来同样自动恢复竖屏手机布局（分别由 Web 层 orientation 媒体查询实时切换）。
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR);
        Window window = getWindow();
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false);
        } else {
            window.getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }

        root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#0B0B10"));
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0B0B10"));
        root.addView(web, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        installCookieProvider();
        showSplash();
        cleanupDownloadTemp();

        root.setOnApplyWindowInsetsListener((v, insets) -> {
            int top = 0, bottom = 0, left = 0, right = 0;
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets bars = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                android.graphics.Insets ime = insets.getInsets(WindowInsets.Type.ime());
                top = bars.top;
                left = bars.left;
                right = bars.right;
                imeInsetBottom = ime.bottom;
                bottom = Math.max(bars.bottom, ime.bottom);
            } else {
                top = insets.getSystemWindowInsetTop();
                left = insets.getSystemWindowInsetLeft();
                right = insets.getSystemWindowInsetRight();
                bottom = insets.getSystemWindowInsetBottom();
                imeInsetBottom = 0;
            }
            insetTop = top;
            insetBottom = bottom;
            insetLeft = left;
            insetRight = right;
            root.setPadding(left, top, right, bottom);
            return insets;
        });

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setUserAgentString(s.getUserAgentString() + " FairyMusicAndroid/2.8");
        s.setTextZoom(100);

        web.addJavascriptInterface(new Bridge(), "FairyNative");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return null;
                if ("https".equals(uri.getScheme()) && ASSET_HOST.equals(uri.getHost())) {
                    String path = uri.getPath();
                    if (path == null || path.equals("/") || path.isEmpty()) path = "/index.html";
                    if (path.startsWith("/")) path = path.substring(1);
                    if (path.contains("..")) return notFound();
                    try {
                        InputStream in = getAssets().open("www/" + path);
                        String mime = mimeOf(path);
                        String enc = mime.startsWith("text/") || mime.contains("javascript") || mime.contains("json") || mime.contains("svg") ? "utf-8" : null;
                        return new WebResourceResponse(mime, enc, in);
                    } catch (Exception e) {
                        return notFound();
                    }
                }
                return null;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return false;
                if ("https".equals(uri.getScheme()) && ASSET_HOST.equals(uri.getHost())) return false;
                if ("http".equals(uri.getScheme()) || "https".equals(uri.getScheme())) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (Exception ignored) {
                    }
                    return true;
                }
                return false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (url != null && url.startsWith("https://" + ASSET_HOST)) {
                    ui.postDelayed(MainActivity.this::dismissSplash, 180);
                }
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                String msg = m.message();
                if (msg != null && msg.length() > 300) msg = msg.substring(0, 300);
                Log.d("FairyWeb", msg + " @" + m.lineNumber());
                return true;
            }
        });
        web.loadUrl("https://" + ASSET_HOST + "/index.html");
        ui.postDelayed(this::dismissSplash, 5000);
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (web == null) return;
        // 横竖屏切换 / 分屏尺寸变化后通知 Web 层重新同步横屏模式与安全区（布局稳定前后各一次）
        Runnable notify = () -> {
            if (web == null) return;
            web.evaluateJavascript(
                    "(function(){try{window.dispatchEvent(new Event('resize'));if(window.__app&&window.__app.syncLayoutMode)window.__app.syncLayoutMode();}catch(e){}})();",
                    null);
        };
        web.postDelayed(notify, 120);
        web.postDelayed(notify, 420);
    }

    private int dp(float value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private boolean isLargeScreenDevice() {
        Configuration c = getResources().getConfiguration();
        int size = c.screenLayout & Configuration.SCREENLAYOUT_SIZE_MASK;
        return c.smallestScreenWidthDp >= 600 || size >= Configuration.SCREENLAYOUT_SIZE_LARGE;
    }

    private void showSplash() {
        FrameLayout content = findViewById(android.R.id.content);
        if (content == null) return;
        FrameLayout overlay = new FrameLayout(this);
        GradientDrawable bg = new GradientDrawable(
                GradientDrawable.Orientation.TL_BR,
                new int[]{Color.parseColor("#17132A"), Color.parseColor("#0F0D18"), Color.parseColor("#0B0B10")});
        overlay.setBackground(bg);
        overlay.setClickable(true);

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER_HORIZONTAL);
        overlay.addView(col, new FrameLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER));

        ImageView icon = new ImageView(this);
        try (InputStream in = getAssets().open("www/app-icon.png")) {
            icon.setImageDrawable(Drawable.createFromStream(in, "app-icon.png"));
        } catch (Exception e) {
            icon.setImageResource(R.mipmap.ic_launcher);
        }
        int iconSize = dp(92);
        col.addView(icon, new LinearLayout.LayoutParams(iconSize, iconSize));
        icon.setAlpha(0f);
        icon.setScaleX(0.82f);
        icon.setScaleY(0.82f);

        TextView title = new TextView(this);
        title.setText("Fairy Music");
        title.setTextColor(Color.WHITE);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24);
        title.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        title.setLetterSpacing(0.03f);
        title.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        titleLp.topMargin = dp(16);
        col.addView(title, titleLp);
        title.setAlpha(0f);
        title.setTranslationY(dp(10));

        TextView sub = new TextView(this);
        sub.setText("把喜欢的歌，装进口袋");
        sub.setTextColor(Color.parseColor("#A7A4B8"));
        sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        sub.setLetterSpacing(0.08f);
        sub.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        subLp.topMargin = dp(7);
        col.addView(sub, subLp);
        sub.setAlpha(0f);
        sub.setTranslationY(dp(8));

        content.addView(overlay, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        splash = overlay;
        splashDismissed = false;

        icon.animate().alpha(1f).scaleX(1f).scaleY(1f)
                .setStartDelay(40).setDuration(460)
                .setInterpolator(new OvershootInterpolator(0.9f)).start();
        title.animate().alpha(1f).translationY(0f)
                .setStartDelay(140).setDuration(360)
                .setInterpolator(new DecelerateInterpolator()).start();
        sub.animate().alpha(1f).translationY(0f)
                .setStartDelay(230).setDuration(360)
                .setInterpolator(new DecelerateInterpolator()).start();
    }

    private void dismissSplash() {
        if (splashDismissed || splash == null) return;
        splashDismissed = true;
        final View overlay = splash;
        splash = null;
        overlay.animate().alpha(0f).scaleX(1.03f).scaleY(1.03f)
                .setDuration(280)
                .setInterpolator(new AccelerateInterpolator())
                .withEndAction(() -> {
                    if (overlay.getParent() instanceof android.view.ViewGroup) {
                        ((android.view.ViewGroup) overlay.getParent()).removeView(overlay);
                    }
                }).start();
    }

    private static WebResourceResponse notFound() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", new HashMap<>(),
                new ByteArrayInputStream(new byte[0]));
    }

    private static String mimeOf(String path) {
        String p = path.toLowerCase();
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".js")) return "application/javascript";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    private void applyBarIcons(boolean darkIcons) {
        Window window = getWindow();
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = window.getInsetsController();
            if (c != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                c.setSystemBarsAppearance(darkIcons ? mask : 0, mask);
            }
        } else {
            int flags = window.getDecorView().getSystemUiVisibility();
            int light = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            if (darkIcons) flags |= light;
            else flags &= ~light;
            window.getDecorView().setSystemUiVisibility(flags);
        }
    }

    @Override
    public void onBackPressed() {
        if (web == null) {
            moveTaskToBack(true);
            return;
        }
        web.evaluateJavascript("(window.__handleBack && window.__handleBack()) ? '1' : '0'", value -> {
            if (!"\"1\"".equals(value)) {
                moveTaskToBack(true);
            }
        });
    }

    @Override
    protected void onDestroy() {
        try {
            TogetherCaptureService.setListener(null);
            TogetherCaptureService.stopCapture(getApplicationContext());
        } catch (Exception ignored) {
        }
        try {
            io.shutdownNow();
        } catch (Exception ignored) {
        }
        if (web != null) {
            try {
                web.destroy();
            } catch (Exception ignored) {
            }
        }
        super.onDestroy();
    }

    private void respond(String cb, boolean ok, String payload) {
        if (cb == null || cb.isEmpty()) return;
        String js = "window.__nfResolve && window.__nfResolve(" + jsQuote(cb) + "," + (ok ? "true" : "false") + "," + jsQuote(payload == null ? "" : payload) + ")";
        ui.post(() -> {
            if (web != null) web.evaluateJavascript(js, null);
        });
    }

    private static String jsQuote(String s) {
        return JSONObject.quote(s).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
    }

    private boolean hasAudioPermission() {
        String perm = Build.VERSION.SDK_INT >= 33 ? Manifest.permission.READ_MEDIA_AUDIO : Manifest.permission.READ_EXTERNAL_STORAGE;
        return checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED;
    }

    private void respondTogetherError(String code, String message) {
        String cb = pendingTogetherCb;
        pendingTogetherCb = null;
        try {
            JSONObject out = new JSONObject();
            out.put("ok", false);
            out.put("code", code == null ? "unknown" : code);
            out.put("message", message == null ? "无法创建一起听房间" : message);
            respond(cb, true, out.toString());
        } catch (Exception ignored) {
            respond(cb, true, "{\"ok\":false,\"code\":\"unknown\"}");
        }
    }

    private void requestTogetherProjection() {
        try {
            MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
            if (mpm == null) {
                respondTogetherError("os", "当前系统不支持音频共享");
                return;
            }
            startActivityForResult(mpm.createScreenCaptureIntent(), REQ_PROJ);
        } catch (Exception e) {
            respondTogetherError("unknown", "无法打开音频共享授权窗口");
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
        if (requestCode == REQ_AUDIO) {
            String cb = pendingAudioCb;
            pendingAudioCb = null;
            respond(cb, true, "{\"granted\":" + granted + "}");
        } else if (requestCode == REQ_NOTIF) {
            String cb = pendingNotifCb;
            pendingNotifCb = null;
            respond(cb, true, "{\"granted\":" + granted + "}");
        } else if (requestCode == REQ_RECORD) {
            if (granted) {
                requestTogetherProjection();
            } else {
                respondTogetherError("permission", "需要授予录音权限，才能采集本机正在播放的歌曲声音");
            }
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_PROJ) return;
        final String cb = pendingTogetherCb;
        pendingTogetherCb = null;
        if (resultCode != RESULT_OK || data == null) {
            try {
                JSONObject out = new JSONObject();
                out.put("ok", false);
                out.put("code", "denied");
                out.put("message", "未允许共享音频授权，无法创建一起听房间");
                respond(cb, true, out.toString());
            } catch (Exception ignored) {
            }
            return;
        }
        TogetherCaptureService.setListener(new TogetherCaptureService.Listener() {
            private boolean settled = false;

            @Override
            public void onReady(int port) {
                if (settled) return;
                settled = true;
                respond(cb, true, "{\"ok\":true,\"port\":" + port + ",\"sampleRate\":48000,\"channels\":2}");
            }

            @Override
            public void onError(String message) {
                if (settled) return;
                settled = true;
                TogetherCaptureService.setListener(null);
                try {
                    JSONObject out = new JSONObject();
                    out.put("ok", false);
                    out.put("code", "engine");
                    out.put("message", message == null ? "启动音频采集失败" : message);
                    respond(cb, true, out.toString());
                } catch (Exception ignored) {
                }
                TogetherCaptureService.stopCapture(getApplicationContext());
            }

            @Override
            public void onStopped() {
                if (!settled) {
                    settled = true;
                    try {
                        JSONObject out = new JSONObject();
                        out.put("ok", false);
                        out.put("code", "stopped");
                        out.put("message", "音频共享已停止");
                        respond(cb, true, out.toString());
                    } catch (Exception ignored) {
                    }
                }
            }
        });
        TogetherCaptureService.start(getApplicationContext(), resultCode, data);
    }

    private String httpCall(JSONObject args) throws Exception {
        String url = args.optString("url", "");
        String method = args.optString("method", "GET").toUpperCase();
        int timeout = args.optInt("timeout", 15000);
        if (timeout < 1000) timeout = 1000;
        if (timeout > 60000) timeout = 60000;
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setRequestMethod(method);
        conn.setConnectTimeout(timeout);
        conn.setReadTimeout(timeout);
        conn.setInstanceFollowRedirects(true);
        conn.setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9");
        JSONObject headers = args.optJSONObject("headers");
        if (headers != null) {
            Iterator<String> it = headers.keys();
            while (it.hasNext()) {
                String k = it.next();
                String v = headers.optString(k, "");
                if (!k.equalsIgnoreCase("Host") && !k.equalsIgnoreCase("Content-Length")) {
                    conn.setRequestProperty(k, v);
                }
            }
        }
        if (conn.getRequestProperty("Cookie") == null) {
            String autoCookie = defaultCookieForUrl(url);
            if (!autoCookie.isEmpty()) conn.setRequestProperty("Cookie", autoCookie);
        }
        String body = args.has("body") && !args.isNull("body") ? args.optString("body", null) : null;
        if (body != null && !method.equals("GET") && !method.equals("HEAD")) {
            conn.setDoOutput(true);
            byte[] data = body.getBytes(StandardCharsets.UTF_8);
            if (conn.getRequestProperty("Content-Type") == null) {
                conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded; charset=UTF-8");
            }
            conn.setFixedLengthStreamingMode(data.length);
            OutputStream os = conn.getOutputStream();
            os.write(data);
            os.flush();
            os.close();
        }
        int status = conn.getResponseCode();
        InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
        String text = "";
        if (is != null) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            int total = 0;
            while ((n = is.read(buf)) > 0) {
                total += n;
                if (total > 6 * 1024 * 1024) break;
                bos.write(buf, 0, n);
            }
            is.close();
            text = new String(bos.toByteArray(), StandardCharsets.UTF_8);
        }
        JSONObject res = new JSONObject();
        res.put("status", status);
        res.put("body", text);
        res.put("url", conn.getURL().toString());
        conn.disconnect();
        return res.toString();
    }

    private String scanLocalSongs() {
        JSONObject res = new JSONObject();
        try {
            res.put("granted", hasAudioPermission());
            if (!hasAudioPermission()) {
                res.put("songs", new JSONArray());
                return res.toString();
            }
            ContentResolver cr = getContentResolver();
            Uri uri = android.provider.MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
            String[] cols = {
                    MediaStore.Audio.Media._ID,
                    MediaStore.Audio.Media.TITLE,
                    MediaStore.Audio.Media.ARTIST,
                    MediaStore.Audio.Media.ALBUM,
                    MediaStore.Audio.Media.ALBUM_ID,
                    MediaStore.Audio.Media.DURATION,
                    MediaStore.Audio.Media.DISPLAY_NAME
            };
            JSONArray arr = new JSONArray();
            Cursor c = null;
            try {
                c = cr.query(uri, cols, MediaStore.Audio.Media.IS_MUSIC + "!=0 AND " + MediaStore.Audio.Media.DURATION + ">=15000", null, MediaStore.Audio.Media.DEFAULT_SORT_ORDER);
                if (c != null) {
                    int iId = c.getColumnIndexOrThrow(MediaStore.Audio.Media._ID);
                    int iTitle = c.getColumnIndexOrThrow(MediaStore.Audio.Media.TITLE);
                    int iArtist = c.getColumnIndexOrThrow(MediaStore.Audio.Media.ARTIST);
                    int iAlbum = c.getColumnIndexOrThrow(MediaStore.Audio.Media.ALBUM);
                    int iAlbumId = c.getColumnIndexOrThrow(MediaStore.Audio.Media.ALBUM_ID);
                    int iDur = c.getColumnIndexOrThrow(MediaStore.Audio.Media.DURATION);
                    int iDisp = c.getColumnIndexOrThrow(MediaStore.Audio.Media.DISPLAY_NAME);
                    int count = 0;
                    while (c.moveToNext() && count < 2500) {
                        long id = c.getLong(iId);
                        String title = c.getString(iTitle);
                        if (title == null || title.trim().isEmpty()) {
                            String disp = c.getString(iDisp);
                            title = disp == null ? "未知歌曲" : disp.replaceAll("\\.[A-Za-z0-9]{2,5}$", "");
                        }
                        String artist = c.getString(iArtist);
                        if (artist == null || artist.trim().isEmpty() || artist.equals("<unknown>")) artist = "未知歌手";
                        String album = c.getString(iAlbum);
                        if (album == null || album.trim().isEmpty() || album.equals("<unknown>")) album = "未知专辑";
                        long dur = c.getLong(iDur);
                        long albumId = c.getLong(iAlbumId);
                        Uri contentUri = ContentUris.withAppendedId(uri, id);
                        JSONObject o = new JSONObject();
                        o.put("id", "local:" + id);
                        o.put("source", "local");
                        o.put("title", title);
                        o.put("artist", artist);
                        o.put("album", album);
                        o.put("cover", "");
                        o.put("url", contentUri.toString());
                        o.put("duration", dur);
                        o.put("albumId", albumId);
                        arr.put(o);
                        count++;
                    }
                }
            } finally {
                if (c != null) c.close();
            }
            res.put("songs", arr);
            res.put("count", arr.length());
        } catch (Exception e) {
            Log.w(TAG, "scanLocal failed", e);
            try {
                res.put("songs", new JSONArray());
                res.put("granted", hasAudioPermission());
                res.put("error", String.valueOf(e.getMessage()));
            } catch (Exception ignored) {
            }
        }
        return res.toString();
    }

    private Bitmap decodeScaled(byte[] data, int target) {
        try {
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(data, 0, data.length, bounds);
            int w = bounds.outWidth, h = bounds.outHeight;
            if (w <= 0 || h <= 0) return null;
            int sample = 1;
            while (w / (sample * 2) >= target && h / (sample * 2) >= target) sample *= 2;
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inSampleSize = sample;
            Bitmap bmp = BitmapFactory.decodeByteArray(data, 0, data.length, opts);
            if (bmp == null) return null;
            int bw = bmp.getWidth(), bh = bmp.getHeight();
            int max = Math.max(bw, bh);
            if (max > target) {
                float scale = (float) target / max;
                Bitmap scaled = Bitmap.createScaledBitmap(bmp, Math.max(1, Math.round(bw * scale)), Math.max(1, Math.round(bh * scale)), true);
                if (scaled != bmp) bmp.recycle();
                bmp = scaled;
            }
            return bmp;
        } catch (Throwable t) {
            return null;
        }
    }

    private String loadLocalCover(JSONObject args) {
        long albumId = args.optLong("albumId", -1);
        String songUrl = args.optString("url", "");
        String key = "a" + albumId + ":" + songUrl;
        String cached = coverCache.get(key);
        if (cached != null) return cached;
        byte[] bytes = null;
        if (albumId > 0) {
            try {
                Uri art = ContentUris.withAppendedId(Uri.parse("content://media/external/audio/albumart"), albumId);
                InputStream in = getContentResolver().openInputStream(art);
                if (in != null) {
                    ByteArrayOutputStream bos = new ByteArrayOutputStream();
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
                    in.close();
                    bytes = bos.toByteArray();
                }
            } catch (Exception ignored) {
            }
        }
        if (bytes == null && songUrl != null && !songUrl.isEmpty()) {
            MediaMetadataRetriever mmr = new MediaMetadataRetriever();
            try {
                mmr.setDataSource(getApplicationContext(), Uri.parse(songUrl));
                bytes = mmr.getEmbeddedPicture();
            } catch (Throwable ignored) {
            } finally {
                try {
                    mmr.release();
                } catch (Exception ignored) {
                }
            }
        }
        String result = "";
        if (bytes != null && bytes.length > 0) {
            Bitmap bmp = decodeScaled(bytes, 300);
            if (bmp != null) {
                try {
                    ByteArrayOutputStream out = new ByteArrayOutputStream();
                    bmp.compress(Bitmap.CompressFormat.JPEG, 74, out);
                    result = "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
                } catch (Exception ignored) {
                } finally {
                    bmp.recycle();
                }
            }
        }
        if (coverCache.size() > 90) coverCache.clear();
        coverCache.put(key, result);
        return result;
    }

    private File downloadDir() {
        File base = getExternalFilesDir(null);
        if (base == null) base = getFilesDir();
        File d = new File(base, "downloads");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    private SharedPreferences downloadPrefs() {
        return getSharedPreferences("fairy_downloads", MODE_PRIVATE);
    }

    private JSONArray readCompletedLocked() {
        try {
            String raw = downloadPrefs().getString("items", "[]");
            return new JSONArray(raw == null || raw.isEmpty() ? "[]" : raw);
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    private void writeCompletedLocked(JSONArray arr) {
        downloadPrefs().edit().putString("items", arr.toString()).apply();
    }

    private String collectDownloadsJson() {
        JSONObject res = new JSONObject();
        try {
            JSONArray out = new JSONArray();
            synchronized (dlLock) {
                JSONArray done = readCompletedLocked();
                for (int i = 0; i < done.length(); i++) {
                    JSONObject o = done.optJSONObject(i);
                    if (o == null) continue;
                    String path = o.optString("path", "");
                    if (path.isEmpty() || !new File(path).exists()) continue;
                    out.put(o);
                }
            }
            for (DlTask t : dlActive.values()) {
                out.put(t.toJson());
            }
            res.put("items", out);
        } catch (Exception e) {
            try {
                res.put("items", new JSONArray());
            } catch (Exception ignored) {
            }
        }
        return res.toString();
    }

    private static String friendlyDownloadError(String msg) {
        if (msg == null || msg.isEmpty()) return "下载失败";
        if (msg.contains("UnknownHost") || msg.contains("Unable to resolve")) return "网络不可用";
        if (msg.contains("timeout") || msg.contains("timed out")) return "连接超时";
        if (msg.contains("Interrupted")) return "已取消";
        return msg.length() > 60 ? msg.substring(0, 60) : msg;
    }

    private void deleteQuietly(File f) {
        try {
            if (f != null && f.exists()) f.delete();
        } catch (Exception ignored) {
        }
    }

    private void runDownload(DlTask t) {
        HttpURLConnection conn = null;
        InputStream in = null;
        OutputStream out = null;
        File tmp = new File(t.tmpPath);
        File target = new File(t.path);
        try {
            // 手动跟随重定向：支持 http→https 跨协议跳转，且每一跳都保留 UA / Referer
            String curUrl = t.sourceUrl;
            for (int hop = 0; ; hop++) {
                if (hop > 6) throw new Exception("重定向次数过多");
                URL u = new URL(curUrl);
                HttpURLConnection c = (HttpURLConnection) u.openConnection();
                c.setInstanceFollowRedirects(false);
                c.setConnectTimeout(15000);
                c.setReadTimeout(30000);
                c.setRequestProperty("User-Agent", UA);
                String referer = "https://music.163.com/";
                if (t.id.startsWith("qq:")) referer = "https://y.qq.com/";
                else if (t.id.startsWith("kugou:")) referer = "https://www.kugou.com/";
                c.setRequestProperty("Referer", referer);
                c.setRequestProperty("Accept", "*/*");
                String dlPlat = t.id.startsWith("qq:") ? "qq" : (t.id.startsWith("kugou:") ? "kugou" : "netease");
                String dlCookie = platformCookie(dlPlat);
                if (!dlCookie.isEmpty()) c.setRequestProperty("Cookie", dlCookie);
                int code = c.getResponseCode();
                if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                    String loc = c.getHeaderField("Location");
                    c.disconnect();
                    if (loc == null || loc.isEmpty()) throw new Exception("下载地址无效");
                    curUrl = new URL(u, loc).toString();
                    continue;
                }
                conn = c;
                if (code < 200 || code >= 300) throw new Exception("服务器返回 " + code);
                break;
            }
            String ct = conn.getContentType();
            String ctl = ct == null ? "" : ct.toLowerCase(Locale.ROOT);
            if (ctl.contains("text/html") || ctl.contains("application/json") || ctl.contains("text/plain")) {
                throw new Exception("链接不是有效的音频文件");
            }
            int total = conn.getContentLength();
            if (total > 0) t.total = total;
            deleteQuietly(tmp);
            deleteQuietly(target);
            in = conn.getInputStream();
            out = new FileOutputStream(tmp);
            byte[] buf = new byte[32768];
            long sum = 0;
            int n;
            while ((n = in.read(buf)) > 0) {
                if (t.cancelled) throw new InterruptedException("已取消");
                out.write(buf, 0, n);
                sum += n;
                t.received = sum;
            }
            out.flush();
            out.close();
            out = null;
            in.close();
            in = null;
            if (t.cancelled) {
                deleteQuietly(tmp);
                return;
            }
            if (sum < 20000) throw new Exception("文件过小，可能不是有效音频");
            if (!tmp.renameTo(target)) {
                FileInputStream fis = new FileInputStream(tmp);
                FileOutputStream fos = new FileOutputStream(target);
                byte[] b = new byte[32768];
                int r;
                while ((r = fis.read(b)) > 0) {
                    if (t.cancelled) throw new InterruptedException("已取消");
                    fos.write(b, 0, r);
                }
                fos.flush();
                fos.close();
                fis.close();
                deleteQuietly(tmp);
            }
            if (t.cancelled) {
                deleteQuietly(target);
                DlTask cur = dlActive.get(t.id);
                if (cur == t) dlActive.remove(t.id);
                return;
            }
            long now = System.currentTimeMillis();
            t.received = sum;
            t.total = sum;
            t.createdAt = now;
            JSONObject rec = t.toJson();
            rec.put("status", "completed");
            rec.put("createdAt", now);
            rec.put("received", sum);
            rec.put("total", sum);
            rec.put("path", target.getAbsolutePath());
            rec.put("url", "file://" + target.getAbsolutePath());
            boolean dropped = false;
            synchronized (dlLock) {
                // 落盘前在锁内复查取消标记，避免取消与完成同时发生时残留一条“已完成”记录
                if (t.cancelled) {
                    dropped = true;
                } else {
                    JSONArray old = readCompletedLocked();
                    JSONArray next = new JSONArray();
                    next.put(rec);
                    for (int i = 0; i < old.length(); i++) {
                        JSONObject o = old.optJSONObject(i);
                        if (o == null) continue;
                        if (t.id.equals(o.optString("id", ""))) continue;
                        next.put(o);
                    }
                    writeCompletedLocked(next);
                }
            }
            if (dropped) {
                deleteQuietly(target);
                DlTask cur = dlActive.get(t.id);
                if (cur == t) dlActive.remove(t.id);
                return;
            }
            DlTask cur = dlActive.get(t.id);
            if (cur == t) dlActive.remove(t.id);
            final String doneTitle = t.title;
            ui.post(() -> {
                try {
                    Toast.makeText(getApplicationContext(), "已下载：" + doneTitle, Toast.LENGTH_SHORT).show();
                } catch (Exception ignored) {
                }
            });
        } catch (Exception e) {
            deleteQuietly(tmp);
            if (t.cancelled) {
                deleteQuietly(target);
                DlTask cur = dlActive.get(t.id);
                if (cur == t) dlActive.remove(t.id);
                return;
            }
            t.status = "failed";
            t.error = friendlyDownloadError(String.valueOf(e.getMessage()));
            t.received = 0;
            dlActive.put(t.id, t);
        } finally {
            try {
                if (out != null) out.close();
            } catch (Exception ignored) {
            }
            try {
                if (in != null) in.close();
            } catch (Exception ignored) {
            }
            if (conn != null) conn.disconnect();
        }
    }

    private String handleDownload(JSONObject a) {
        String action = a.optString("action", "");
        String id = a.optString("id", "").trim();
        if ("cancel".equals(action)) {
            if (!id.isEmpty()) {
                DlTask t = dlActive.get(id);
                if (t != null) {
                    t.cancelled = true;
                    dlActive.remove(id);
                    deleteQuietly(new File(t.tmpPath));
                }
            }
            return collectDownloadsJson();
        }
        if ("remove".equals(action)) {
            if (!id.isEmpty()) {
                DlTask t = dlActive.get(id);
                if (t != null) {
                    t.cancelled = true;
                    dlActive.remove(id);
                    deleteQuietly(new File(t.tmpPath));
                }
                synchronized (dlLock) {
                    JSONArray old = readCompletedLocked();
                    JSONArray next = new JSONArray();
                    for (int i = 0; i < old.length(); i++) {
                        JSONObject o = old.optJSONObject(i);
                        if (o == null) continue;
                        if (id.equals(o.optString("id", ""))) {
                            deleteQuietly(new File(o.optString("path", "")));
                            continue;
                        }
                        next.put(o);
                    }
                    writeCompletedLocked(next);
                }
            }
            return collectDownloadsJson();
        }
        if ("clearDone".equals(action)) {
            synchronized (dlLock) {
                JSONArray old = readCompletedLocked();
                for (int i = 0; i < old.length(); i++) {
                    JSONObject o = old.optJSONObject(i);
                    if (o != null) deleteQuietly(new File(o.optString("path", "")));
                }
                writeCompletedLocked(new JSONArray());
            }
            return collectDownloadsJson();
        }
        if (!"start".equals(action)) return collectDownloadsJson();
        String sourceUrl = a.optString("url", "").trim();
        if (id.isEmpty() || sourceUrl.isEmpty()) return collectDownloadsJson();
        DlTask prev = dlActive.get(id);
        if (prev != null) {
            if ("downloading".equals(prev.status)) return collectDownloadsJson();
            if ("failed".equals(prev.status)) {
                dlActive.remove(id, prev);
            }
        }
        synchronized (dlLock) {
            JSONArray done = readCompletedLocked();
            for (int i = 0; i < done.length(); i++) {
                JSONObject o = done.optJSONObject(i);
                if (o != null && id.equals(o.optString("id", "")) && new File(o.optString("path", "")).exists()) {
                    return collectDownloadsJson();
                }
            }
        }
        String safeId = id.replaceAll("[^A-Za-z0-9_-]", "_");
        if (safeId.length() > 64) safeId = safeId.substring(0, 64);
        String lower = sourceUrl.toLowerCase(Locale.ROOT);
        int qp = lower.indexOf('?');
        String clean = qp >= 0 ? lower.substring(0, qp) : lower;
        String ext = ".mp3";
        if (clean.endsWith(".flac")) ext = ".flac";
        else if (clean.endsWith(".m4a") || clean.endsWith(".mp4")) ext = ".m4a";
        else if (clean.endsWith(".aac")) ext = ".aac";
        else if (clean.endsWith(".ogg")) ext = ".ogg";
        else if (clean.endsWith(".wav")) ext = ".wav";
        File dir = downloadDir();
        DlTask t = new DlTask();
        t.id = id;
        t.uid = a.optString("uid", id);
        t.songId = a.optString("songId", a.optString("id", ""));
        t.title = a.optString("title", "未知歌曲");
        t.artist = a.optString("artist", "未知歌手");
        t.album = a.optString("album", "未知专辑");
        t.cover = a.optString("cover", "");
        t.quality = a.optString("quality", "");
        t.duration = a.optLong("duration", 0);
        t.sourceUrl = sourceUrl;
        t.path = new File(dir, safeId + ext).getAbsolutePath();
        t.tmpPath = t.path + ".part";
        t.createdAt = System.currentTimeMillis();
        t.status = "downloading";
        dlActive.put(id, t);
        Thread th = new Thread(() -> runDownload(t), "fairy-dl-" + safeId);
        th.setDaemon(true);
        th.start();
        return collectDownloadsJson();
    }

    private void cleanupDownloadTemp() {
        try {
            File dir = downloadDir();
            File[] files = dir.listFiles();
            if (files == null) return;
            for (File f : files) {
                if (f.getName().endsWith(".part")) deleteQuietly(f);
            }
        } catch (Exception ignored) {
        }
    }

    private String getVolumeInfo() {
        try {
            AudioManager am = (AudioManager) getSystemService(AUDIO_SERVICE);
            if (am == null) return "{\"cur\":0,\"max\":15,\"percent\":0}";
            int cur = am.getStreamVolume(AudioManager.STREAM_MUSIC);
            int max = Math.max(1, am.getStreamMaxVolume(AudioManager.STREAM_MUSIC));
            JSONObject o = new JSONObject();
            o.put("cur", cur);
            o.put("max", max);
            o.put("percent", Math.round(cur * 100f / max));
            return o.toString();
        } catch (Exception e) {
            return "{\"cur\":0,\"max\":15,\"percent\":0}";
        }
    }

    private String networkInfoJson() {
        JSONObject o = new JSONObject();
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            boolean connected = false, wifi = false, cellular = false, ethernet = false, metered = false, vpn = false;
            String type = "none";
            if (cm != null) {
                Network active = cm.getActiveNetwork();
                NetworkCapabilities caps = active == null ? null : cm.getNetworkCapabilities(active);
                if (caps != null) {
                    wifi = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
                    cellular = caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR);
                    ethernet = caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET);
                    vpn = caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN);
                    connected = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
                    metered = cm.isActiveNetworkMetered();
                    type = wifi ? "wifi" : (cellular ? "cellular" : (ethernet ? "ethernet" : (vpn ? "vpn" : "other")));
                }
            }
            o.put("connected", connected);
            o.put("wifi", wifi);
            o.put("cellular", cellular);
            o.put("ethernet", ethernet);
            o.put("vpn", vpn);
            o.put("metered", metered);
            o.put("type", type);
        } catch (Exception e) {
            try { o.put("connected", true); } catch (Exception ignored) { }
        }
        return o.toString();
    }

    /* v6.0 跨端：当前音频输出设备监听（手机端显示“正在用什么设备听歌”） */
    private static int audioRouteScore(AudioDeviceInfo d) {
        if (d == null) return -1;
        switch (d.getType()) {
            case AudioDeviceInfo.TYPE_USB_HEADSET:
            case AudioDeviceInfo.TYPE_USB_DEVICE:
            case AudioDeviceInfo.TYPE_USB_ACCESSORY:
                return 90;
            case AudioDeviceInfo.TYPE_BLUETOOTH_A2DP:
            case AudioDeviceInfo.TYPE_BLUETOOTH_SCO:
                return 80;
            case AudioDeviceInfo.TYPE_WIRED_HEADSET:
            case AudioDeviceInfo.TYPE_WIRED_HEADPHONES:
                return 70;
            case AudioDeviceInfo.TYPE_LINE_ANALOG:
                return 55;
            case AudioDeviceInfo.TYPE_HDMI:
            case AudioDeviceInfo.TYPE_HDMI_ARC:
                return 45;
            case AudioDeviceInfo.TYPE_BUILTIN_SPEAKER:
                return 10;
            case AudioDeviceInfo.TYPE_TELEPHONY:
            case AudioDeviceInfo.TYPE_BUILTIN_EARPIECE:
                return -1;
            default:
                return (Build.VERSION.SDK_INT >= 31 && d.getType() == AudioDeviceInfo.TYPE_BLE_HEADSET)
                    || (Build.VERSION.SDK_INT >= 31 && d.getType() == AudioDeviceInfo.TYPE_BLE_SPEAKER) ? 75 : 20;
        }
    }

    private static String audioRouteKind(AudioDeviceInfo d) {
        if (d == null) return "speaker";
        switch (d.getType()) {
            case AudioDeviceInfo.TYPE_USB_HEADSET:
            case AudioDeviceInfo.TYPE_USB_DEVICE:
            case AudioDeviceInfo.TYPE_USB_ACCESSORY:
                return "usb";
            case AudioDeviceInfo.TYPE_BLUETOOTH_A2DP:
            case AudioDeviceInfo.TYPE_BLUETOOTH_SCO:
                return "bluetooth";
            case AudioDeviceInfo.TYPE_WIRED_HEADSET:
            case AudioDeviceInfo.TYPE_WIRED_HEADPHONES:
                return "wired";
            case AudioDeviceInfo.TYPE_BUILTIN_SPEAKER:
                return "speaker";
            case AudioDeviceInfo.TYPE_HDMI:
            case AudioDeviceInfo.TYPE_HDMI_ARC:
                return "hdmi";
            default:
                return (Build.VERSION.SDK_INT >= 31 && (d.getType() == AudioDeviceInfo.TYPE_BLE_HEADSET || d.getType() == AudioDeviceInfo.TYPE_BLE_SPEAKER)) ? "bluetooth" : "other";
        }
    }

    private static String audioRouteKindLabel(String kind) {
        if ("usb".equals(kind)) return "USB 声卡";
        if ("bluetooth".equals(kind)) return "蓝牙音频";
        if ("wired".equals(kind)) return "有线耳机";
        if ("speaker".equals(kind)) return "手机扬声器";
        if ("hdmi".equals(kind)) return "HDMI 音频";
        return "其他设备";
    }

    private String audioRouteJson() {
        JSONObject o = new JSONObject();
        try {
            AudioManager am = (AudioManager) getSystemService(AUDIO_SERVICE);
            AudioDeviceInfo dev = null;
            if (am != null && Build.VERSION.SDK_INT >= 33) {
                try {
                    AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                        .build();
                    java.util.List<AudioDeviceInfo> active = am.getAudioDevicesForAttributes(attrs);
                    if (active != null) {
                        for (AudioDeviceInfo d : active) {
                            if (d.isSink() && audioRouteScore(d) > 0) { dev = d; break; }
                        }
                    }
                } catch (Throwable ignored) { }
            }
            if (dev == null && am != null) {
                try {
                    int best = -1;
                    for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                        if (!d.isSink()) continue;
                        int s = audioRouteScore(d);
                        if (s > best) { best = s; dev = d; }
                    }
                } catch (Throwable ignored) { }
            }
            String kind = audioRouteKind(dev);
            String product = "";
            int type = 0;
            if (dev != null) {
                type = dev.getType();
                try {
                    CharSequence pn = dev.getProductName();
                    if (pn != null) product = pn.toString().trim();
                } catch (Throwable ignored) { }
                if (product.startsWith("Android ")) product = ""; // 过滤“Android 设备”这类无信息量的占位名
            }
            String label = audioRouteKindLabel(kind);
            String name = product.isEmpty() ? label : (product + " · " + label);
            o.put("ok", dev != null);
            o.put("known", dev != null);
            o.put("kind", kind);
            o.put("kindLabel", label);
            o.put("type", type);
            o.put("product", product);
            o.put("name", name);
            o.put("model", Build.MANUFACTURER + " " + Build.MODEL);
        } catch (Exception e) {
            try {
                o.put("ok", false);
                o.put("known", false);
                o.put("kind", "speaker");
                o.put("name", "手机扬声器");
            } catch (Exception ignored) { }
        }
        return o.toString();
    }

    /* v2.5：平台账号绑定（应用内官方网页登录，凭证仅保存在本机 SharedPreferences） */
    private void handlePlatformAuth(final JSONObject a, final String cb) {
        try {
            String action = a.optString("action", "all");
            SharedPreferences p = accountPrefs();
            JSONObject out = new JSONObject();
            if ("all".equals(action)) {
                JSONObject accounts = new JSONObject();
                for (String pf : new String[]{"netease", "qq", "kugou"}) {
                    String raw = p.getString("acct_" + pf, "");
                    if (raw.isEmpty()) continue;
                    try {
                        accounts.put(pf, new JSONObject(raw));
                    } catch (Exception ignored) {
                    }
                }
                out.put("accounts", accounts);
            } else if ("cookie".equals(action)) {
                out.put("cookie", platformCookie(a.optString("platform", "")));
            } else if ("save".equals(action)) {
                String pf = a.optString("platform", "");
                if (!pf.matches("netease|qq|kugou")) {
                    respond(cb, false, "未知平台");
                    return;
                }
                JSONObject meta = a.optJSONObject("meta");
                if (meta == null) meta = new JSONObject();
                meta.put("cookie", a.optString("cookie", ""));
                meta.put("loggedIn", true);
                meta.put("at", System.currentTimeMillis());
                p.edit().putString("acct_" + pf, meta.toString()).apply();
                out.put("ok", true);
            } else if ("remove".equals(action)) {
                String pf = a.optString("platform", "");
                p.edit().remove("acct_" + pf).apply();
                out.put("ok", true);
            } else {
                out.put("ok", false);
            }
            respond(cb, true, out.toString());
        } catch (Exception e) {
            respond(cb, false, String.valueOf(e.getMessage()));
        }
    }

    private static boolean cookieLooksValid(String platform, String cookie) {
        if (cookie == null || cookie.isEmpty()) return false;
        if ("netease".equals(platform)) return cookie.contains("MUSIC_U=");
        if ("qq".equals(platform)) return cookie.matches("(?s).*(^|;\\s*)(uin|p_uin|luin|qqmusic_key|qm_keystones|skey)=.*");
        if ("kugou".equals(platform)) return cookie.contains("userid=") || cookie.contains("token=");
        return false;
    }

    private static String mergeCookies(String... sources) {
        java.util.LinkedHashMap<String, String> map = new java.util.LinkedHashMap<>();
        for (String src : sources) {
            if (src == null || src.isEmpty()) continue;
            for (String part : src.split(";")) {
                String kv = part.trim();
                if (kv.isEmpty()) continue;
                int eq = kv.indexOf('=');
                if (eq <= 0) continue;
                map.put(kv.substring(0, eq).trim(), kv);
            }
        }
        StringBuilder sb = new StringBuilder();
        for (String kv : map.values()) {
            if (sb.length() > 0) sb.append("; ");
            sb.append(kv);
        }
        return sb.toString();
    }

    private String collectLoginCookie(String platform) {
        try {
            CookieManager cm = CookieManager.getInstance();
            cm.flush();
            String[] urls;
            if ("qq".equals(platform)) {
                urls = new String[]{"https://y.qq.com", "https://i.y.qq.com", "https://u.y.qq.com", "https://music.qq.com", "https://ptlogin2.qq.com"};
            } else if ("kugou".equals(platform)) {
                urls = new String[]{"https://www.kugou.com", "https://m.kugou.com", "https://login.kugou.com", "https://user.kugou.com"};
            } else {
                urls = new String[]{"https://music.163.com", "https://music.163.com/m/"};
            }
            String[] got = new String[urls.length];
            for (int i = 0; i < urls.length; i++) got[i] = cm.getCookie(urls[i]);
            String merged = mergeCookies(got);
            // 通过官方登录弹窗拿到的 Cookie 往往走的是默认浏览器 UA 对应的域名，做一次全量兜底
            if (!cookieLooksValid(platform, merged)) {
                merged = mergeCookies(merged, cm.getCookie("https://music.163.com"), cm.getCookie("https://y.qq.com"), cm.getCookie("https://www.kugou.com"));
            }
            return merged;
        } catch (Exception e) {
            return "";
        }
    }

    private void openPlatformLogin(final JSONObject a, final String cb) {
        ui.post(() -> {
            final String platform = a.optString("platform", "netease");
            String url = a.optString("url", "");
            if (url.isEmpty()) {
                if ("qq".equals(platform)) url = "https://y.qq.com/n/ryqq/login";
                else if ("kugou".equals(platform)) url = "https://m.kugou.com/";
                else url = "https://music.163.com/m/login";
            }
            final String title = a.optString("title", "平台账号登录");
            final Dialog dlg = new Dialog(this);
            final boolean[] answered = {false};
            final java.util.function.Consumer<JSONObject> finish = (res) -> {
                if (answered[0]) return;
                answered[0] = true;
                try {
                    dlg.dismiss();
                } catch (Exception ignored) {
                }
                respond(cb, true, res.toString());
            };

            LinearLayout box = new LinearLayout(this);
            box.setOrientation(LinearLayout.VERTICAL);
            box.setBackgroundColor(Color.WHITE);

            TextView tvTitle = new TextView(this);
            tvTitle.setText(title);
            tvTitle.setTextColor(Color.parseColor("#1D1D1F"));
            tvTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
            tvTitle.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
            tvTitle.setPadding(dp(18), dp(14), dp(18), dp(10));
            box.addView(tvTitle, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

            final WebView lw = new WebView(this);
            lw.setBackgroundColor(Color.WHITE);
            WebSettings ls = lw.getSettings();
            ls.setJavaScriptEnabled(true);
            ls.setDomStorageEnabled(true);
            ls.setDatabaseEnabled(true);
            ls.setAllowFileAccess(false);
            ls.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
            ls.setUserAgentString(UA);
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            cm.setAcceptThirdPartyCookies(lw, true);
            lw.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    Uri u = request.getUrl();
                    if (u == null) return false;
                    String sch = u.getScheme();
                    return !("http".equals(sch) || "https".equals(sch));
                }
            });
            lw.setWebChromeClient(new WebChromeClient());
            lw.loadUrl(url);
            box.addView(lw, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));

            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
            row.setPadding(dp(14), dp(8), dp(14), dp(10));
            Button cancel = new Button(this);
            cancel.setText("取消");
            cancel.setAllCaps(false);
            cancel.setOnClickListener(v -> {
                JSONObject res = new JSONObject();
                try {
                    res.put("ok", false);
                    res.put("cancelled", true);
                } catch (Exception ignored) {
                }
                finish.accept(res);
            });
            Button done = new Button(this);
            done.setText("我已完成登录");
            done.setAllCaps(false);
            done.setOnClickListener(v -> {
                String cookie = collectLoginCookie(platform);
                if (!cookieLooksValid(platform, cookie)) {
                    Toast.makeText(getApplicationContext(), "尚未检测到登录状态，请先完成登录", Toast.LENGTH_SHORT).show();
                    return;
                }
                JSONObject res = new JSONObject();
                try {
                    res.put("ok", true);
                    res.put("cookie", cookie);
                } catch (Exception ignored) {
                }
                finish.accept(res);
            });
            row.addView(cancel);
            row.addView(done);
            box.addView(row, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

            dlg.setOnCancelListener(d -> {
                JSONObject res = new JSONObject();
                try {
                    res.put("ok", false);
                    res.put("cancelled", true);
                } catch (Exception ignored) {
                }
                finish.accept(res);
            });
            dlg.setContentView(box);
            dlg.show();
            try {
                Window w = dlg.getWindow();
                if (w != null) {
                    android.util.DisplayMetrics dm = getResources().getDisplayMetrics();
                    w.setLayout(Math.round(dm.widthPixels * 0.94f), Math.round(dm.heightPixels * 0.86f));
                }
            } catch (Exception ignored) {
            }
        });
    }

    /* ======================= v2.7 网易云 App 扫码登录（原生 weapi） ======================= */
    private static final String NE_WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
    private static final String NE_IV = "0102030405060708";
    private static final String NE_PRESET_KEY = "0CoJUm6Qyw8W8jud";
    private static final String NE_BASE62 = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    private static final String NE_MODULUS_HEX = "00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7";
    private static final BigInteger NE_EXPONENT = BigInteger.valueOf(0x10001L);
    private static final SecureRandom NE_RANDOM = new SecureRandom();

    private static String neAesEncrypt(String text, String key) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/CBC/PKCS5Padding");
        SecretKeySpec keySpec = new SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "AES");
        IvParameterSpec ivSpec = new IvParameterSpec(NE_IV.getBytes(StandardCharsets.UTF_8));
        cipher.init(Cipher.ENCRYPT_MODE, keySpec, ivSpec);
        return Base64.encodeToString(cipher.doFinal(text.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
    }

    private static String neRandomSecret() {
        StringBuilder sb = new StringBuilder(16);
        for (int i = 0; i < 16; i++) sb.append(NE_BASE62.charAt(NE_RANDOM.nextInt(NE_BASE62.length())));
        return sb.toString();
    }

    private static String neRsaEncrypt(String secret) {
        byte[] sb = secret.getBytes(StandardCharsets.UTF_8);
        BigInteger num = BigInteger.ZERO;
        for (int i = sb.length - 1; i >= 0; i--) {
            num = num.shiftLeft(8).or(BigInteger.valueOf(sb[i] & 0xff));
        }
        BigInteger mod = new BigInteger(NE_MODULUS_HEX, 16);
        String hex = num.modPow(NE_EXPONENT, mod).toString(16);
        StringBuilder out = new StringBuilder(256);
        for (int i = hex.length(); i < 256; i++) out.append('0');
        out.append(hex);
        return out.toString();
    }

    private static String neWeapiBody(JSONObject data) throws Exception {
        String text = data == null ? "{}" : data.toString();
        String secret = neRandomSecret();
        String params = neAesEncrypt(neAesEncrypt(text, NE_PRESET_KEY), secret);
        String encSecKey = neRsaEncrypt(secret);
        return "params=" + URLEncoder.encode(params, "UTF-8") + "&encSecKey=" + encSecKey;
    }

    private static String neCookieFromSetCookie(List<String> lines) {
        Map<String, String> map = new HashMap<>();
        if (lines != null) {
            for (String line : lines) {
                if (line == null) continue;
                String first = line.split(";")[0];
                int eq = first.indexOf('=');
                if (eq > 0) map.put(first.substring(0, eq).trim(), first.substring(eq + 1).trim());
            }
        }
        String[] keep = {"MUSIC_U", "MUSIC_A", "MUSIC_R_U", "__csrf", "__remember_me", "NMTID", "WEVNSM", "os", "mode", "info", "JSESSIONID-WYYY"};
        StringBuilder sb = new StringBuilder();
        for (String k : keep) {
            String v = map.get(k);
            if (v == null || v.isEmpty()) continue;
            if (sb.length() > 0) sb.append("; ");
            sb.append(k).append('=').append(v);
        }
        return sb.toString();
    }

    private JSONObject neWeapiPost(String path, JSONObject data) throws Exception {
        String body = neWeapiBody(data);
        HttpURLConnection conn = (HttpURLConnection) new URL("https://music.163.com/weapi" + path).openConnection();
        conn.setRequestMethod("POST");
        conn.setConnectTimeout(10000);
        conn.setReadTimeout(12000);
        conn.setInstanceFollowRedirects(false);
        conn.setDoOutput(true);
        conn.setRequestProperty("User-Agent", NE_WEB_UA);
        conn.setRequestProperty("Referer", "https://music.163.com/");
        conn.setRequestProperty("Origin", "https://music.163.com");
        conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        conn.setFixedLengthStreamingMode(bytes.length);
        OutputStream os = conn.getOutputStream();
        os.write(bytes);
        os.flush();
        os.close();
        int status = conn.getResponseCode();
        InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
        String text = "";
        if (is != null) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) > 0) {
                bos.write(buf, 0, n);
                if (bos.size() > 1024 * 1024) break;
            }
            is.close();
            text = new String(bos.toByteArray(), StandardCharsets.UTF_8);
        }
        List<String> setCookies = new java.util.ArrayList<>();
        try {
            Map<String, List<String>> hf = conn.getHeaderFields();
            for (Map.Entry<String, List<String>> e : hf.entrySet()) {
                if (e.getKey() != null && "Set-Cookie".equalsIgnoreCase(e.getKey()) && e.getValue() != null) {
                    setCookies.addAll(e.getValue());
                }
            }
        } catch (Exception ignored) {
        }
        conn.disconnect();
        JSONObject j;
        try {
            j = new JSONObject(text);
        } catch (Exception e) {
            j = new JSONObject();
            j.put("code", -1);
            j.put("message", "网易云接口返回异常");
        }
        JSONObject out = new JSONObject();
        out.put("code", j.optInt("code", 0));
        String msg = j.optString("message", "");
        if (msg.isEmpty()) msg = j.optString("msg", "");
        out.put("message", msg);
        if (j.has("unikey")) out.put("unikey", j.optString("unikey", ""));
        if (j.has("nickname")) out.put("nickname", j.optString("nickname", ""));
        if (j.optInt("code", 0) == 803) {
            String cookie = j.optString("cookie", "");
            if (!cookie.contains("MUSIC_U=")) cookie = neCookieFromSetCookie(setCookies);
            out.put("cookie", cookie);
        }
        return out;
    }

    private String saveQrImageToGallery(String dataUrl) {
        JSONObject out = new JSONObject();
        try {
            String b64 = String.valueOf(dataUrl == null ? "" : dataUrl);
            int comma = b64.indexOf(',');
            if (comma >= 0) b64 = b64.substring(comma + 1);
            byte[] png = Base64.decode(b64, Base64.DEFAULT);
            if (png == null || png.length == 0) throw new Exception("二维码图片为空");
            if (Build.VERSION.SDK_INT < 29) {
                out.put("ok", false);
                out.put("message", "当前系统版本不支持直接保存到相册，请用另一台设备扫码");
                return out.toString();
            }
            boolean isGif = png.length > 3 && png[0] == 'G' && png[1] == 'I' && png[2] == 'F';
            String mime = isGif ? "image/gif" : "image/png";
            String fileName = isGif ? "fairy-music-netease-login.gif" : "fairy-music-netease-login.png";
            ContentValues cv = new ContentValues();
            cv.put(MediaStore.Images.Media.DISPLAY_NAME, fileName);
            cv.put(MediaStore.Images.Media.MIME_TYPE, mime);
            cv.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/Fairy Music");
            cv.put(MediaStore.Images.Media.IS_PENDING, 1);
            Uri uri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cv);
            if (uri == null) throw new Exception("无法写入相册");
            OutputStream os = getContentResolver().openOutputStream(uri);
            if (os == null) throw new Exception("无法写入相册");
            os.write(png);
            os.flush();
            os.close();
            cv.clear();
            cv.put(MediaStore.Images.Media.IS_PENDING, 0);
            getContentResolver().update(uri, cv, null, null);
            out.put("ok", true);
            out.put("uri", uri.toString());
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("message", e.getMessage() == null ? "保存二维码失败" : e.getMessage());
            } catch (Exception ignored) {
            }
        }
        return out.toString();
    }

    private void handleNeteaseLogin(final JSONObject a, final String cb) {
        final String action = a.optString("action", "");
        if ("saveQr".equals(action)) {
            io.execute(() -> respond(cb, true, saveQrImageToGallery(a.optString("dataUrl", ""))));
            return;
        }
        if ("openApp".equals(action)) {
            ui.post(() -> {
                JSONObject out = new JSONObject();
                try {
                    Intent intent = getPackageManager().getLaunchIntentForPackage("com.netease.cloudmusic");
                    if (intent == null) {
                        intent = new Intent(Intent.ACTION_VIEW, Uri.parse("orpheus://login"));
                        if (intent.resolveActivity(getPackageManager()) == null) intent = null;
                    }
                    if (intent != null) {
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(intent);
                        out.put("ok", true);
                        out.put("installed", true);
                    } else {
                        out.put("ok", false);
                        out.put("installed", false);
                    }
                } catch (Exception e) {
                    try {
                        out.put("ok", false);
                        out.put("installed", false);
                        out.put("message", String.valueOf(e.getMessage()));
                    } catch (Exception ignored) {
                    }
                }
                respond(cb, true, out.toString());
            });
            return;
        }
        io.execute(() -> {
            JSONObject out = new JSONObject();
            try {
                if ("start".equals(action)) {
                    JSONObject req = new JSONObject();
                    req.put("type", 1);
                    JSONObject j = neWeapiPost("/login/qrcode/unikey", req);
                    String key = j.optString("unikey", "");
                    if (j.optInt("code", 0) == 200 && !key.isEmpty()) {
                        out.put("ok", true);
                        out.put("key", key);
                        out.put("url", "https://music.163.com/login?codekey=" + key);
                    } else {
                        out.put("ok", false);
                        out.put("message", j.optString("message", "").isEmpty() ? "二维码生成失败，请稍后重试" : j.optString("message", ""));
                        out.put("code", j.optInt("code", 0));
                    }
                } else if ("poll".equals(action)) {
                    String key = a.optString("key", "");
                    if (key.isEmpty()) {
                        out.put("status", "error");
                        out.put("message", "二维码信息已失效，请刷新");
                    } else {
                        JSONObject req = new JSONObject();
                        req.put("key", key);
                        req.put("type", 1);
                        JSONObject j = neWeapiPost("/login/qrcode/client/login", req);
                        int code = j.optInt("code", 0);
                        if (code == 800) {
                            out.put("status", "expired");
                            out.put("message", "二维码已过期，点击刷新");
                        } else if (code == 801) {
                            out.put("status", "waiting");
                            out.put("message", "请用网易云音乐 App 扫一扫");
                        } else if (code == 802) {
                            out.put("status", "scanned");
                            String nick = j.optString("nickname", "");
                            out.put("message", nick.isEmpty() ? "已扫码，请在网易云音乐中确认登录" : "已扫码（" + nick + "），请在网易云音乐中确认登录");
                        } else if (code == 803) {
                            String cookie = j.optString("cookie", "");
                            out.put("status", "confirmed");
                            out.put("cookie", cookie);
                            out.put("message", cookie.contains("MUSIC_U=") ? "登录成功" : "网易云没有下发登录凭证，请改用官方网页登录");
                        } else if (code == 8821) {
                            out.put("status", "blocked");
                            out.put("code", 8821);
                            out.put("message", "网易云拦截了第三方扫码登录（风控 8821），请改用官方网页登录");
                        } else {
                            out.put("status", "blocked");
                            out.put("code", code);
                            String msg = j.optString("message", "");
                            out.put("message", msg.isEmpty() ? "扫码登录失败，请改用官方网页登录" : msg);
                        }
                    }
                } else {
                    out.put("status", "error");
                    out.put("message", "未知扫码操作");
                }
            } catch (Exception e) {
                try {
                    out.put("status", "error");
                    out.put("message", "网络异常，请检查网络后重试");
                } catch (Exception ignored) {
                }
            }
            respond(cb, true, out.toString());
        });
    }

    private class Bridge {
        @JavascriptInterface
        public String sync(String method, String argsJson) {
            try {
                if ("playerState".equals(method)) {
                    return PlaybackService.getStateJson();
                }
                if ("volume".equals(method)) {
                    return getVolumeInfo();
                }
                if ("hasAudioPermission".equals(method)) {
                    return "{\"granted\":" + hasAudioPermission() + "}";
                }
                if ("downloads".equals(method)) {
                    return collectDownloadsJson();
                }
                if ("networkInfo".equals(method)) {
                    return networkInfoJson();
                }
                if ("systemPalette".equals(method)) {
                    JSONObject o = new JSONObject();
                    o.put("supported", false);
                    if (Build.VERSION.SDK_INT >= 31) {
                        try {
                            android.content.res.Resources sys = android.content.res.Resources.getSystem();
                            int dark = sys.getColor(android.R.color.system_accent1_300);
                            int light = sys.getColor(android.R.color.system_accent1_600);
                            int dark2 = sys.getColor(android.R.color.system_accent2_300);
                            int light2 = sys.getColor(android.R.color.system_accent2_600);
                            o.put("supported", true);
                            o.put("dark", String.format("#%06x", dark & 0xFFFFFF));
                            o.put("light", String.format("#%06x", light & 0xFFFFFF));
                            o.put("dark2", String.format("#%06x", dark2 & 0xFFFFFF));
                            o.put("light2", String.format("#%06x", light2 & 0xFFFFFF));
                        } catch (Throwable t) {
                            o.put("supported", false);
                        }
                    }
                    return o.toString();
                }
                if ("audioRoute".equals(method)) {
                    return audioRouteJson();
                }
                if ("device".equals(method)) {
                    JSONObject o = new JSONObject();
                    o.put("version", "2.14.0");
                    o.put("sdk", Build.VERSION.SDK_INT);
                    o.put("model", Build.MANUFACTURER + " " + Build.MODEL);
                    int night = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
                    o.put("night", night == Configuration.UI_MODE_NIGHT_YES);
                    o.put("width", getResources().getDisplayMetrics().widthPixels);
                    o.put("height", getResources().getDisplayMetrics().heightPixels);
                    o.put("widthDp", getResources().getConfiguration().screenWidthDp);
                    o.put("heightDp", getResources().getConfiguration().screenHeightDp);
                    o.put("tablet", isLargeScreenDevice());
                    int navCode = navModeCode();
                    o.put("navModeCode", navCode);
                    o.put("navMode", navModeName());
                    o.put("gestureNav", navCode >= 2);
                    o.put("insetTop", insetTop);
                    o.put("insetBottom", insetBottom);
                    o.put("insetLeft", insetLeft);
                    o.put("insetRight", insetRight);
                    o.put("imeBottom", imeInsetBottom);
                    return o.toString();
                }
            } catch (Exception e) {
                return "{}";
            }
            return "{}";
        }

        @JavascriptInterface
        public void call(final String method, final String argsJson, final String cb) {
            JSONObject args;
            try {
                args = new JSONObject(argsJson == null || argsJson.isEmpty() ? "{}" : argsJson);
            } catch (Exception e) {
                args = new JSONObject();
            }
            final JSONObject a = args;
            switch (method == null ? "" : method) {
                case "http":
                    io.execute(() -> {
                        try {
                            respond(cb, true, httpCall(a));
                        } catch (Exception e) {
                            respond(cb, false, String.valueOf(e.getMessage()));
                        }
                    });
                    break;
                case "turnCreds":
                    io.execute(() -> {
                        JSONObject out = new JSONObject();
                        try {
                            JSONObject req = new JSONObject();
                            req.put("url", "https://speed.cloudflare.com/turn-creds");
                            req.put("method", "GET");
                            req.put("timeout", 6500);
                            JSONObject hd = new JSONObject();
                            hd.put("Origin", "https://speed.cloudflare.com");
                            hd.put("Referer", "https://speed.cloudflare.com/");
                            hd.put("Accept", "application/json");
                            hd.put("User-Agent", UA);
                            req.put("headers", hd);
                            JSONObject raw = new JSONObject(httpCall(req));
                            int status = raw.optInt("status", 0);
                            String body = raw.optString("body", "");
                            if (status >= 200 && status < 300 && body.length() > 0) {
                                JSONObject j = new JSONObject(body);
                                JSONObject one = new JSONObject();
                                JSONArray urlsRaw = j.optJSONArray("urls");
                                if (urlsRaw != null) one.put("urls", urlsRaw);
                                else one.put("urls", j.optString("urls", ""));
                                one.put("username", j.optString("username", ""));
                                one.put("credential", j.optString("credential", ""));
                                JSONArray ice = new JSONArray();
                                ice.put(one);
                                out.put("ok", true);
                                out.put("iceServers", ice);
                            } else {
                                out.put("ok", false);
                                out.put("iceServers", new JSONArray());
                                out.put("status", status);
                            }
                        } catch (Exception e) {
                            try {
                                out.put("ok", false);
                                out.put("iceServers", new JSONArray());
                                out.put("error", String.valueOf(e.getMessage()));
                            } catch (Exception ignored) {
                            }
                        }
                        respond(cb, true, out.toString());
                    });
                    break;
                case "scanLocal":
                    if (!hasAudioPermission()) {
                        respond(cb, true, "{\"granted\":false,\"songs\":[]}");
                    } else {
                        io.execute(() -> respond(cb, true, scanLocalSongs()));
                    }
                    break;
                case "download":
                    io.execute(() -> {
                        try {
                            respond(cb, true, handleDownload(a));
                        } catch (Exception e) {
                            respond(cb, false, String.valueOf(e.getMessage()));
                        }
                    });
                    break;
                case "localCover":
                    io.execute(() -> respond(cb, true, "{\"cover\":" + jsQuote(loadLocalCover(a)) + "}"));
                    break;
                case "requestAudioPermission":
                    ui.post(() -> {
                        if (hasAudioPermission()) {
                            respond(cb, true, "{\"granted\":true}");
                            return;
                        }
                        pendingAudioCb = cb;
                        String perm = Build.VERSION.SDK_INT >= 33 ? Manifest.permission.READ_MEDIA_AUDIO : Manifest.permission.READ_EXTERNAL_STORAGE;
                        requestPermissions(new String[]{perm}, REQ_AUDIO);
                    });
                    break;
                case "requestNotifications":
                    ui.post(() -> {
                        if (Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
                            respond(cb, true, "{\"granted\":true}");
                            return;
                        }
                        pendingNotifCb = cb;
                        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF);
                    });
                    break;
                case "requestPinWidget":
                    ui.post(() -> {
                        try {
                            boolean ok = false;
                            if (Build.VERSION.SDK_INT >= 26) {
                                AppWidgetManager mgr = AppWidgetManager.getInstance(getApplicationContext());
                                if (mgr.isRequestPinAppWidgetSupported()) {
                                    ComponentName cn = new ComponentName(getApplicationContext(), FairyWidgetProvider.class);
                                    ok = mgr.requestPinAppWidget(cn, null, null);
                                }
                            }
                            respond(cb, true, "{\"ok\":" + ok + "}");
                        } catch (Exception e) {
                            respond(cb, false, String.valueOf(e.getMessage()));
                        }
                    });
                    break;
                case "player":
                    try {
                        String action = a.optString("action", "");
                        if ("playQueue".equals(action)) {
                            String queue = a.optJSONArray("queue") == null ? "[]" : a.optJSONArray("queue").toString();
                            int index = a.optInt("index", 0);
                            int mode = a.optInt("mode", 1);
                            PlaybackService.playQueue(getApplicationContext(), queue, index, mode);
                        } else if ("setQueue".equals(action)) {
                            String queue = a.optJSONArray("queue") == null ? "[]" : a.optJSONArray("queue").toString();
                            int index = a.optInt("index", 0);
                            int mode = a.optInt("mode", 1);
                            PlaybackService.setQueue(getApplicationContext(), queue, index, mode);
                        } else if ("control".equals(action)) {
                            String cmd = a.optString("cmd", "");
                            long value = a.optLong("value", 0);
                            PlaybackService.control(getApplicationContext(), cmd, value);
                        }
                        respond(cb, true, PlaybackService.getStateJson());
                    } catch (Exception e) {
                        respond(cb, false, String.valueOf(e.getMessage()));
                    }
                    break;
                case "audioFx":
                    ui.post(() -> {
                        try {
                            if ("set".equals(a.optString("action", "get"))) {
                                JSONObject cfg = a.optJSONObject("config");
                                respond(cb, true, PlaybackService.setFxConfig(getApplicationContext(), cfg));
                            } else {
                                respond(cb, true, PlaybackService.getFxStateJson(getApplicationContext()));
                            }
                        } catch (Exception e) {
                            respond(cb, false, String.valueOf(e.getMessage()));
                        }
                    });
                    break;
                case "volumeSet":
                    ui.post(() -> {
                        try {
                            AudioManager am = (AudioManager) getSystemService(AUDIO_SERVICE);
                            if (am != null) {
                                int max = Math.max(1, am.getStreamMaxVolume(AudioManager.STREAM_MUSIC));
                                int pct = Math.max(0, Math.min(100, a.optInt("percent", 50)));
                                int target = Math.round(pct * max / 100f);
                                am.setStreamVolume(AudioManager.STREAM_MUSIC, target, 0);
                            }
                        } catch (Exception ignored) {
                        }
                        respond(cb, true, getVolumeInfo());
                    });
                    break;
                case "setUi":
                    ui.post(() -> {
                        try {
                            String bg = a.optString("bg", "#0B0B10");
                            root.setBackgroundColor(Color.parseColor(bg));
                            applyBarIcons(a.optBoolean("darkIcons", false));
                            if (web != null) web.setBackgroundColor(Color.parseColor(bg));
                        } catch (Exception ignored) {
                        }
                        respond(cb, true, "{}");
                    });
                    break;
                case "toast":
                    ui.post(() -> Toast.makeText(getApplicationContext(), a.optString("text", ""), Toast.LENGTH_SHORT).show());
                    respond(cb, true, "{}");
                    break;
                case "vibrate":
                    try {
                        int ms = Math.max(4, Math.min(60, a.optInt("ms", 8)));
                        Vibrator v = (Vibrator) getSystemService(VIBRATOR_SERVICE);
                        if (v != null && v.hasVibrator()) {
                            v.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE));
                        }
                    } catch (Exception ignored) {
                    }
                    respond(cb, true, "{}");
                    break;
                case "togetherCapture":
                    {
                        String tca = a.optString("action", "status");
                        if ("stop".equals(tca)) {
                            TogetherCaptureService.setListener(null);
                            TogetherCaptureService.stopCapture(getApplicationContext());
                            respond(cb, true, "{\"ok\":true}");
                        } else if ("status".equals(tca)) {
                            try {
                                JSONObject out = new JSONObject();
                                out.put("ok", true);
                                out.put("running", TogetherCaptureService.isRunning());
                                out.put("port", TogetherCaptureService.getPort());
                                out.put("sdk", Build.VERSION.SDK_INT);
                                out.put("supported", Build.VERSION.SDK_INT >= 29);
                                respond(cb, true, out.toString());
                            } catch (Exception e) {
                                respond(cb, false, String.valueOf(e.getMessage()));
                            }
                        } else {
                            ui.post(() -> {
                                if (Build.VERSION.SDK_INT < 29) {
                                    try {
                                        JSONObject out = new JSONObject();
                                        out.put("ok", false);
                                        out.put("code", "os");
                                        out.put("message", "手机端当房主需要 Android 10 及以上系统");
                                        respond(cb, true, out.toString());
                                    } catch (Exception ignored) {
                                    }
                                    return;
                                }
                                if (TogetherCaptureService.isRunning() && TogetherCaptureService.getPort() > 0) {
                                    respond(cb, true, "{\"ok\":true,\"port\":" + TogetherCaptureService.getPort() + ",\"sampleRate\":48000,\"channels\":2}");
                                    return;
                                }
                                pendingTogetherCb = cb;
                                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_RECORD);
                                    return;
                                }
                                requestTogetherProjection();
                            });
                        }
                    }
                    break;
                case "openUrl":
                    ui.post(() -> {
                        try {
                            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(a.optString("url", ""))));
                        } catch (Exception ignored) {
                        }
                    });
                    respond(cb, true, "{}");
                    break;
                case "shareText":
                    ui.post(() -> {
                        try {
                            String text = a.optString("text", "");
                            String title = a.optString("title", "分享歌曲");
                            if (text.trim().isEmpty()) {
                                respond(cb, true, "{\"ok\":false}");
                                return;
                            }
                            Intent send = new Intent(Intent.ACTION_SEND);
                            send.setType("text/plain");
                            send.putExtra(Intent.EXTRA_SUBJECT, title);
                            send.putExtra(Intent.EXTRA_TEXT, text);
                            startActivity(Intent.createChooser(send, title));
                            respond(cb, true, "{\"ok\":true}");
                        } catch (Exception e) {
                            respond(cb, false, String.valueOf(e.getMessage()));
                        }
                    });
                    break;
                case "platformAuth":
                    handlePlatformAuth(a, cb);
                    break;
                case "platformLogin":
                    openPlatformLogin(a, cb);
                    break;
                case "neteaseLogin":
                    handleNeteaseLogin(a, cb);
                    break;
                default:
                    respond(cb, false, "unknown method: " + method);
                    break;
            }
        }
    }
}