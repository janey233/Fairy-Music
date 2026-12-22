package com.fairy.music;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Shader;
import android.os.Bundle;
import android.view.View;
import android.widget.RemoteViews;

import java.io.File;
import java.io.FileOutputStream;

/**
 * 安卓桌面小组件（4×2）：显示当前歌曲封面 / 歌名 / 歌手 / 进度，并提供上一首、播放暂停、下一首。
 * 状态由 PlaybackService 写入 SharedPreferences，封面写入 filesDir/widget_cover.png；
 * 甚至应用进程被回收后，桌面仍可显示最后一次播放信息并引导回到应用。
 */
public class FairyWidgetProvider extends AppWidgetProvider {
    private static final String PREFS = "fairy_widget";
    private static final String COVER_FILE = "widget_cover.png";
    private static final Object LOCK = new Object();

    private static Bitmap sCoverCache;
    private static long sCoverStamp = -1L;

    private static int pendingFlags() {
        return PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
    }

    private static PendingIntent openAppIntent(Context ctx) {
        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(ctx, 7300, open, pendingFlags());
    }

    private static PendingIntent serviceIntent(Context ctx, String action, int reqCode) {
        Intent cmd = new Intent(ctx, PlaybackService.class).setAction(action);
        return PendingIntent.getService(ctx, reqCode, cmd, pendingFlags());
    }

    private static File coverFile(Context ctx) {
        return new File(ctx.getFilesDir(), COVER_FILE);
    }

    private static Bitmap roundCover(Bitmap src, int sizePx, float radiusPx) {
        if (src == null || src.isRecycled()) return null;
        Bitmap out = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(out);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setFilterBitmap(true);
        BitmapShader shader = new BitmapShader(src, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP);
        float scale = Math.max(sizePx / (float) src.getWidth(), sizePx / (float) src.getHeight());
        Matrix m = new Matrix();
        m.setScale(scale, scale);
        m.postTranslate((sizePx - src.getWidth() * scale) / 2f, (sizePx - src.getHeight() * scale) / 2f);
        shader.setLocalMatrix(m);
        paint.setShader(shader);
        canvas.drawRoundRect(new RectF(0, 0, sizePx, sizePx), radiusPx, radiusPx, paint);
        return out;
    }

    private static boolean writeCover(Context ctx, Bitmap cover) {
        Bitmap rounded = null;
        FileOutputStream fos = null;
        try {
            rounded = roundCover(cover, 192, 52f);
            if (rounded == null) return false;
            File dir = ctx.getFilesDir();
            if (dir != null && !dir.exists()) dir.mkdirs();
            File tmp = new File(ctx.getFilesDir(), COVER_FILE + ".tmp");
            File dst = coverFile(ctx);
            fos = new FileOutputStream(tmp);
            if (!rounded.compress(Bitmap.CompressFormat.PNG, 100, fos)) return false;
            fos.flush();
            fos.close();
            fos = null;
            if (dst.exists()) dst.delete();
            if (!tmp.renameTo(dst)) {
                tmp.delete();
                return false;
            }
            return true;
        } catch (Exception e) {
            return false;
        } finally {
            try {
                if (fos != null) fos.close();
            } catch (Exception ignored) {
            }
            if (rounded != null && !rounded.isRecycled()) rounded.recycle();
        }
    }

    private static Bitmap loadCover(Context ctx) {
        try {
            File f = coverFile(ctx);
            if (!f.exists() || f.length() <= 0) return null;
            long stamp = f.lastModified() * 31L + f.length();
            if (sCoverCache != null && !sCoverCache.isRecycled() && stamp == sCoverStamp) return sCoverCache;
            Bitmap bmp = BitmapFactory.decodeFile(f.getAbsolutePath());
            if (bmp == null) return null;
            sCoverCache = bmp;
            sCoverStamp = stamp;
            return bmp;
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * 由 PlaybackService 调用：持久化当前播放状态并刷新所有桌面小组件。
     */
    public static void sync(Context ctx, String status, String id, String title, String artist,
                            String album, String coverUrl, Bitmap cover, long position, long duration) {
        if (ctx == null) return;
        synchronized (LOCK) {
            try {
                String st = status == null || status.isEmpty() ? "idle" : status;
                String tid = id == null ? "" : id;
                SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
                String sig = (coverUrl == null ? "" : coverUrl) + "|" + tid;
                String oldSig = sp.getString("cover_sig", "");
                SharedPreferences.Editor ed = sp.edit()
                        .putString("status", st)
                        .putString("track_id", tid)
                        .putString("title", title == null ? "" : title)
                        .putString("artist", artist == null ? "" : artist)
                        .putString("album", album == null ? "" : album)
                        .putString("cover_url", coverUrl == null ? "" : coverUrl)
                        .putLong("position", Math.max(0L, position))
                        .putLong("duration", Math.max(0L, duration))
                        .putLong("updated_at", System.currentTimeMillis());
                if (cover != null && !cover.isRecycled()) {
                    if (!sig.equals(oldSig) || !coverFile(ctx).exists()) {
                        if (writeCover(ctx, cover)) ed.putString("cover_sig", sig);
                    }
                } else if (!sig.equals(oldSig)) {
                    File f = coverFile(ctx);
                    if (f.exists()) f.delete();
                    ed.putString("cover_sig", sig);
                }
                ed.apply();
            } catch (Exception ignored) {
            }
            updateAll(ctx);
        }
    }

    private static RemoteViews buildViews(Context ctx) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String status = sp.getString("status", "idle");
        String id = sp.getString("track_id", "");
        String title = sp.getString("title", "");
        String artist = sp.getString("artist", "");
        long pos = sp.getLong("position", 0L);
        long dur = sp.getLong("duration", 0L);
        boolean hasTrack = id != null && !id.isEmpty();
        boolean isPlaying = "playing".equals(status) || "preparing".equals(status);
        if (title == null || title.isEmpty()) title = ctx.getString(R.string.widget_idle_title);
        if (artist == null || artist.isEmpty()) artist = ctx.getString(hasTrack ? R.string.widget_unknown_artist : R.string.widget_idle_subtitle);

        RemoteViews rv = new RemoteViews(ctx.getPackageName(), R.layout.widget_fairy);
        rv.setTextViewText(R.id.widget_title, title);
        rv.setTextViewText(R.id.widget_artist, artist);
        Bitmap cover = loadCover(ctx);
        if (cover != null && !cover.isRecycled()) {
            rv.setImageViewBitmap(R.id.widget_cover, cover);
        } else {
            rv.setImageViewResource(R.id.widget_cover, R.drawable.widget_art_placeholder);
        }
        if (dur > 0) {
            int progress = (int) Math.max(0, Math.min(1000, Math.round(pos * 1000.0 / dur)));
            rv.setViewVisibility(R.id.widget_progress, View.VISIBLE);
            rv.setProgressBar(R.id.widget_progress, 1000, progress, false);
        } else {
            rv.setViewVisibility(R.id.widget_progress, View.INVISIBLE);
            rv.setProgressBar(R.id.widget_progress, 1000, 0, false);
        }
        rv.setImageViewResource(R.id.widget_toggle, isPlaying ? R.drawable.ic_notif_pause : R.drawable.ic_notif_play);

        PendingIntent openPi = openAppIntent(ctx);
        rv.setOnClickPendingIntent(R.id.widget_root, openPi);
        rv.setOnClickPendingIntent(R.id.widget_cover, openPi);
        rv.setOnClickPendingIntent(R.id.widget_title, openPi);
        rv.setOnClickPendingIntent(R.id.widget_artist, openPi);

        boolean canControl = hasTrack && PlaybackService.isAlive();
        if (canControl) {
            rv.setOnClickPendingIntent(R.id.widget_prev, serviceIntent(ctx, PlaybackService.ACTION_PREV, 7301));
            rv.setOnClickPendingIntent(R.id.widget_toggle, serviceIntent(ctx, isPlaying ? PlaybackService.ACTION_PAUSE : PlaybackService.ACTION_PLAY, 7302));
            rv.setOnClickPendingIntent(R.id.widget_next, serviceIntent(ctx, PlaybackService.ACTION_NEXT, 7303));
        } else {
            rv.setOnClickPendingIntent(R.id.widget_prev, openPi);
            rv.setOnClickPendingIntent(R.id.widget_toggle, openPi);
            rv.setOnClickPendingIntent(R.id.widget_next, openPi);
        }
        return rv;
    }

    private static void updateAll(Context ctx) {
        try {
            AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
            int[] ids = mgr.getAppWidgetIds(new ComponentName(ctx, FairyWidgetProvider.class));
            if (ids == null || ids.length == 0) return;
            RemoteViews views = buildViews(ctx);
            for (int id : ids) mgr.updateAppWidget(id, views);
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        synchronized (LOCK) {
            updateAll(context);
        }
    }

    @Override
    public void onEnabled(Context context) {
        synchronized (LOCK) {
            updateAll(context);
        }
    }

    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager appWidgetManager, int appWidgetId, Bundle newOptions) {
        super.onAppWidgetOptionsChanged(context, appWidgetManager, appWidgetId, newOptions);
        synchronized (LOCK) {
            updateAll(context);
        }
    }
}