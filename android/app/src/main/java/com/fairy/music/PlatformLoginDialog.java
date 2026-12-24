package com.fairy.music;

import android.app.Activity;
import android.app.Dialog;
import android.graphics.Color;
import android.net.Uri;
import android.os.Handler;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

/**
 * 平台账号登录弹窗（由 MainActivity.openPlatformLogin 抽离）。
 * UI 结构、WebView 配置、Cookie 校验与回调返回结构与原实现完全一致，宿主能力通过 Host 接口回调。
 */
final class PlatformLoginDialog {
    private PlatformLoginDialog() {
    }

    interface Host {
        String collectCookie(String platform);

        boolean cookieLooksValid(String platform, String cookie);

        void respond(String cb, boolean ok, String payload);

        int dp(float value);
    }

    static void open(final Activity activity, Handler ui, final String ua, final JSONObject a, final String cb, final Host host) {
        ui.post(() -> {
            final String platform = a.optString("platform", "netease");
            String url = a.optString("url", "");
            if (url.isEmpty()) {
                if ("qq".equals(platform)) url = "https://y.qq.com/n/ryqq/login";
                else if ("kugou".equals(platform)) url = "https://m.kugou.com/";
                else url = "https://music.163.com/m/login";
            }
            final String title = a.optString("title", "平台账号登录");
            final Dialog dlg = new Dialog(activity);
            final boolean[] answered = {false};
            final java.util.function.Consumer<JSONObject> finish = (res) -> {
                if (answered[0]) return;
                answered[0] = true;
                try {
                    dlg.dismiss();
                } catch (Exception ignored) {
                }
                host.respond(cb, true, res.toString());
            };

            LinearLayout box = new LinearLayout(activity);
            box.setOrientation(LinearLayout.VERTICAL);
            box.setBackgroundColor(Color.WHITE);

            TextView tvTitle = new TextView(activity);
            tvTitle.setText(title);
            tvTitle.setTextColor(Color.parseColor("#1D1D1F"));
            tvTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
            tvTitle.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
            tvTitle.setPadding(host.dp(18), host.dp(14), host.dp(18), host.dp(10));
            box.addView(tvTitle, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

            final WebView lw = new WebView(activity);
            lw.setBackgroundColor(Color.WHITE);
            WebSettings ls = lw.getSettings();
            ls.setJavaScriptEnabled(true);
            ls.setDomStorageEnabled(true);
            ls.setDatabaseEnabled(true);
            ls.setAllowFileAccess(false);
            ls.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
            ls.setUserAgentString(ua);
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

            LinearLayout row = new LinearLayout(activity);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
            row.setPadding(host.dp(14), host.dp(8), host.dp(14), host.dp(10));
            Button cancel = new Button(activity);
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
            Button done = new Button(activity);
            done.setText("我已完成登录");
            done.setAllCaps(false);
            done.setOnClickListener(v -> {
                String cookie = host.collectCookie(platform);
                if (!host.cookieLooksValid(platform, cookie)) {
                    Toast.makeText(activity.getApplicationContext(), "尚未检测到登录状态，请先完成登录", Toast.LENGTH_SHORT).show();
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
                    android.util.DisplayMetrics dm = activity.getResources().getDisplayMetrics();
                    w.setLayout(Math.round(dm.widthPixels * 0.94f), Math.round(dm.heightPixels * 0.86f));
                }
            } catch (Exception ignored) {
            }
        });
    }
}
