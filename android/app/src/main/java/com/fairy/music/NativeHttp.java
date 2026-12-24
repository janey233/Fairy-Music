package com.fairy.music;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;

/**
 * 原生桥通用 HTTP 请求执行器（由 MainActivity.httpCall 抽离，纯 HttpURLConnection 执行逻辑）。
 * Cookie 补全策略通过 CookieProvider 回调注入，行为与原实现完全一致（仅当调用方未显式设置 Cookie 时惰性读取）。
 */
final class NativeHttp {
    private NativeHttp() {
    }

    interface CookieProvider {
        String cookieFor(String url);
    }

    static String call(JSONObject args, CookieProvider cookies) throws Exception {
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
            String autoCookie = cookies.cookieFor(url);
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
}
