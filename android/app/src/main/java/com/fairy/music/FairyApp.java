package com.fairy.music;

import android.app.Application;
import android.webkit.WebView;

public class FairyApp extends Application {
    @Override
    public void onCreate() {
        super.onCreate();
        // 开启 WebView 调试，便于桌面端调试工具检查手机端界面
        WebView.setWebContentsDebuggingEnabled(true);
    }
}