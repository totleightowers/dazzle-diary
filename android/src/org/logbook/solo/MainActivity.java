package org.logbook.solo;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.os.Bundle;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLDecoder;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.Map;

/**
 * The whole app. No server, no network stack of its own.
 *
 * The page is served from the APK's own assets over a virtual https origin, so
 * it gets a secure context (IndexedDB, service workers) and ordinary relative
 * URLs. Three things the page cannot do for itself are handled here:
 *
 *   /covers/… /photos/…  read files from the app's private storage
 *   /__net/?url=…        fetch another origin (the shops send no CORS headers)
 *   LogbookNative        write those files back
 */
public class MainActivity extends Activity {

    private static final String HOST = "appassets.androidplatform.net";
    private static final String ORIGIN = "https://" + HOST;
    private static final int FILE_CHOOSER = 1;
    private static final int DAC_SYNC = 2;
    private static final int DAC_ORDERS = 3;
    private static final int BACKUP_DOCUMENT = 4;
    private static final int SESSION_NOTIFICATIONS = 5;
    private static java.lang.ref.WeakReference<MainActivity> active = new java.lang.ref.WeakReference<>(null);
    private long openProject;
    private BackupDownload backup;
    private static final int MAX_DOWNLOAD = 12 * 1024 * 1024;

    private WebView web;
    private ValueCallback<Uri[]> pendingFiles;
    private Uri cameraOut;              // where a capture in progress will land
    private File store;
    private CoverThumbnails thumbnails;
    private boolean appPageReady, ordersResultPending;
    private String pendingOrdersResult;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        backup = new BackupDownload(getContentResolver());
        ShareProvider.cleanup(this);
        store = new File(getFilesDir(), "media");
        //noinspection ResultOfMethodCallIgnored
        store.mkdirs();
        thumbnails = new CoverThumbnails(getCacheDir());

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFFFBF9F5);

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        if (Build.VERSION.SDK_INT >= 26)
            web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setBackgroundColor(0xFFFBF9F5);
        web.addJavascriptInterface(new Bridge(), "LogbookNative");

        web.setWebViewClient(new WebViewClient() {
            @Override public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                pageTrusted = false;
                appPageReady = false;
                pendingFiles = null;
                backup.abort();
                if (view.getParent() instanceof ViewGroup) ((ViewGroup)view.getParent()).removeView(view);
                web = null;
                view.destroy();
                if (!isFinishing() && !isDestroyed()) {
                    new android.app.AlertDialog.Builder(MainActivity.this)
                        .setTitle("WebView stopped")
                        .setMessage("Reopen Dazzle Diary to continue. If a backup was interrupted, create it again.")
                        .setCancelable(false)
                        .setPositiveButton("Reopen", new android.content.DialogInterface.OnClickListener() {
                            @Override public void onClick(android.content.DialogInterface d, int which) { recreate(); }
                        })
                        .setNegativeButton("Close", new android.content.DialogInterface.OnClickListener() {
                            @Override public void onClick(android.content.DialogInterface d, int which) { finish(); }
                        }).show();
                }
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                return route(r.getUrl());
            }
            /* A JavascriptInterface belongs to the WebView, not to a page, so
               anything that ever loaded here could call it. Top-level
               navigation away from the app is already refused below; this is
               the second lock, in case a future change opens the first. */
            @Override public void onPageStarted(WebView v, String url, android.graphics.Bitmap f) {
                pageTrusted = HOST.equals(Uri.parse(url).getHost());
                appPageReady = false;
            }
            @Override public void onPageFinished(WebView v, String url) {
                appPageReady = pageTrusted && HOST.equals(Uri.parse(url).getHost());
                if (appPageReady && ordersResultPending) handOrders(pendingOrdersResult);
                if (openProject > 0 || TimerNotification.pending(MainActivity.this)) deliverTimer();
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (HOST.equals(u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) {}
                return true;
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb,
                                                      FileChooserParams params) {
                if (pendingFiles != null) pendingFiles.onReceiveValue(null);
                pendingFiles = cb;
                boolean many = params != null && params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
                Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
                pick.addCategory(Intent.CATEGORY_OPENABLE);
                pick.setType(mimeFor(params));
                String[] extra = extraMimes(params);
                if (extra.length > 1) pick.putExtra(Intent.EXTRA_MIME_TYPES, extra);
                if (many) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                Intent chooser = Intent.createChooser(pick, many ? "Add photos" : "Add a photo");
                Intent camera = cameraIntent(params);
                if (camera != null) chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{ camera });
                try {
                    startActivityForResult(chooser, FILE_CHOOSER);
                    return true;
                } catch (ActivityNotFoundException e) { pendingFiles = null; cameraOut = null; return false; }
            }
        });

        root.addView(web, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        active = new java.lang.ref.WeakReference<>(this);
        long id = notificationProject(getIntent());
        web.loadUrl(ORIGIN + "/index.html" + (id > 0 ? "#/p/" + id : ""));
    }

    private long notificationProject(Intent intent) {
        return TimerNotification.OPEN.equals(intent.getAction()) ? intent.getLongExtra("project", 0) : 0;
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        openProject = notificationProject(intent);
        if (openProject > 0) deliverTimer();
    }

    static void timerChanged() {
        MainActivity screen = active.get();
        if (screen != null) screen.deliverTimer();
    }

    private void deliverTimer() {
        if (!appPageReady || !pageTrusted || web == null) return;
        web.evaluateJavascript("window.__timerChanged && window.__timerChanged(" + openProject + ")", null);
        openProject = 0;
    }

    @Override protected void onResume() {
        super.onResume();
        TimerNotification.refresh(this);
        if (TimerNotification.pending(this)) deliverTimer();
    }

    private void requestSessionNotifications() {
        if (Build.VERSION.SDK_INT < 33 || isFinishing() || isDestroyed() ||
                checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                    == android.content.pm.PackageManager.PERMISSION_GRANTED) return;
        android.content.SharedPreferences settings = getPreferences(MODE_PRIVATE);
        if (settings.getBoolean("askedForNotifications", false)) return;
        settings.edit().putBoolean("askedForNotifications", true).apply();
        requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, SESSION_NOTIFICATIONS);
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == SESSION_NOTIFICATIONS) TimerNotification.refresh(this);
    }

    /* ------------------------------------------------------------- routing */

    private WebResourceResponse route(Uri uri) {
        if (uri == null || !HOST.equals(uri.getHost())) return null;
        String path = uri.getPath() == null ? "/" : uri.getPath();

        try {
            if (path.startsWith("/__net/")) return proxy(uri.getQueryParameter("url"));
            if (path.startsWith("/covers/") || path.startsWith("/photos/"))
                return media(path, path.startsWith("/covers/") && "1".equals(uri.getQueryParameter("thumb")));
            return asset(path);
        } catch (Exception e) {
            return new WebResourceResponse("text/plain", "utf-8", 500, "Error",
                    headers(), new ByteArrayInputStream(String.valueOf(e.getMessage()).getBytes()));
        }
    }

    /** Bundled app files. Anything unknown falls back to index.html for routing. */
    private WebResourceResponse asset(String path) throws IOException {
        String name = path.equals("/") ? "index.html" : path.substring(1);
        InputStream in;
        try { in = getAssets().open("web/" + name); }
        catch (IOException miss) { in = getAssets().open("web/index.html"); name = "index.html"; }
        return new WebResourceResponse(mimeOf(name), "utf-8", 200, "OK", headers(), in);
    }

    /** Covers and progress photos, from the app's private storage. */
    private WebResourceResponse media(String path, boolean preview) throws IOException {
        File f = new File(store, path.substring(1));
        if (!f.getCanonicalPath().startsWith(store.getCanonicalPath() + File.separator) || !f.isFile())
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not found",
                    headers(), new ByteArrayInputStream(new byte[0]));
        Map<String, String> h = headers();
        if (preview && f.getCanonicalFile().getParentFile().equals(new File(store, "covers").getCanonicalFile())) {
            h.put("Cache-Control", "private, no-store");
            InputStream in = thumbnails.open(f);
            if (in != null) return new WebResourceResponse("image/webp", null, 200, "OK", h, in);
        } else {
            h.put("Cache-Control", "public, max-age=31536000, immutable");
        }
        return new WebResourceResponse(mimeOf(f.getName()), null, 200, "OK", h,
                new java.io.FileInputStream(f));
    }

    /**
     * The shops serve no CORS headers, so the page cannot call them directly.
     * Fetch on its behalf. Only https, only GET, and the response is handed
     * back verbatim.
     */
    private WebResourceResponse proxy(String raw) throws IOException {
        if (raw == null) throw new IOException("no url");
        URL u = new URL(URLDecoder.decode(raw, "UTF-8"));

        /* Redirects are followed by hand so every hop is checked. Letting
           HttpURLConnection follow them would mean only the first URL was ever
           tested, and an allowed host could bounce the request anywhere. */
        HttpURLConnection c = null;
        for (int hop = 0; ; hop++) {
            if (!"https".equalsIgnoreCase(u.getProtocol())) throw new IOException("https only");
            if (!allowedHost(u.getHost())) throw new IOException("host not allowed: " + u.getHost());
            if (hop > 5) throw new IOException("too many redirects");
            c = open(u);
            int status = c.getResponseCode();
            if (status != 301 && status != 302 && status != 303 && status != 307 && status != 308) break;
            String next = c.getHeaderField("Location");
            c.disconnect();
            if (next == null) throw new IOException("redirect without a location");
            u = new URL(u, next);
        }
        return respond(c);
    }

    /* The shops this app knows about, and the CDN they serve pictures from.
       This list and app/core/shops.js have to agree: a shop added there and not
       here cannot be reached at all, and says only "HTTP 500" while doing it.
       That happened with Munimade, so a test now holds the two in step. */
    private static final String[] ALLOWED = {
        "diamondartclub.com", "mysticaldreamdiamonds.com", "pressedandplaced.com",
        "diamondartuk.co.uk", "fallongems.com", "diamondartstudio.co.uk",
        "munimade.com", "diamondartisanshop.com",
        "cdn.shopify.com", "myshopify.com", "wp.com"
    };

    private static boolean allowedHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase(java.util.Locale.ROOT);
        for (String ok : ALLOWED) if (h.equals(ok) || h.endsWith("." + ok)) return true;
        return false;
    }

    private HttpURLConnection open(URL u) throws IOException {
        HttpURLConnection c = (HttpURLConnection) u.openConnection();
        c.setInstanceFollowRedirects(false);
        c.setConnectTimeout(20000);
        c.setReadTimeout(30000);
        c.setRequestProperty("User-Agent", "DazzleDiary/2.0 (personal logbook)");
        c.setRequestProperty("Accept", "application/json, image/*;q=0.9, */*;q=0.8");
        return c;
    }

    private WebResourceResponse respond(HttpURLConnection c) throws IOException {
        int code = c.getResponseCode();
        InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
        if (in == null) in = new ByteArrayInputStream(new byte[0]);
        String type = c.getContentType();
        if (type == null) type = "application/octet-stream";
        String mime = type.split(";")[0].trim();
        return new WebResourceResponse(mime, "utf-8", code, code >= 400 ? "Error" : "OK", headers(), in);
    }

    private Map<String, String> headers() {
        Map<String, String> h = new HashMap<>();
        h.put("Access-Control-Allow-Origin", ORIGIN);
        return h;
    }

    private static String mimeOf(String name) {
        String n = name.toLowerCase();
        if (n.endsWith(".html")) return "text/html";
        if (n.endsWith(".js") || n.endsWith(".mjs")) return "text/javascript";
        if (n.endsWith(".css")) return "text/css";
        if (n.endsWith(".txt")) return "text/plain";
        if (n.endsWith(".json")) return "application/json";
        if (n.endsWith(".webmanifest")) return "application/manifest+json";
        if (n.endsWith(".woff2")) return "font/woff2";
        if (n.endsWith(".svg")) return "image/svg+xml";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".webp")) return "image/webp";
        if (n.endsWith(".gif")) return "image/gif";
        return "image/jpeg";
    }

    /* -------------------------------------------------------------- bridge */

    /** True while the WebView is showing the packaged app and not a remote page. */
    private volatile boolean pageTrusted = true;

    public class Bridge {
        private void mustBeOurPage() {
            if (!pageTrusted) throw new SecurityException("not available to this page");
        }

        @JavascriptInterface
        public String syncTimer(String snapshot, String ack) {
            mustBeOurPage();
            String pending = TimerNotification.sync(MainActivity.this, snapshot, ack);
            if (snapshot != null && pending == null && Build.VERSION.SDK_INT >= 33) {
                runOnUiThread(new Runnable() {
                    @Override public void run() { requestSessionNotifications(); }
                });
            }
            return pending;
        }

        @JavascriptInterface
        public boolean shareRecap(String kind, String data) {
            mustBeOurPage();
            if (data == null || data.length() > 12 * 1024 * 1024) return false;
            final Intent send = new Intent(Intent.ACTION_SEND);
            if ("text".equals(kind) && data.length() < 16000) {
                send.setType("text/plain");
                send.putExtra(Intent.EXTRA_TEXT, data);
            } else if (("png".equals(kind) && data.startsWith("iVBORw0KGgo")) ||
                       ("html".equals(kind) && data.startsWith("PCFkb2N0eXBlIGh0bWw+"))) {
                ShareProvider.cleanup(MainActivity.this);
                String name = java.util.UUID.randomUUID().toString() + "." + kind;
                File file = new File(ShareProvider.folder(MainActivity.this), name);
                try (FileOutputStream out = new FileOutputStream(file)) {
                    out.write(Base64.decode(data, Base64.DEFAULT));
                } catch (Exception e) { file.delete(); return false; }
                Uri uri = new Uri.Builder().scheme("content").authority(ShareProvider.AUTHORITY)
                    .appendPath(name).build();
                send.setType("html".equals(kind) ? "text/html" : "image/png");
                send.putExtra(Intent.EXTRA_STREAM, uri);
                send.setClipData(android.content.ClipData.newRawUri("Dazzle Diary", uri));
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } else return false;
            runOnUiThread(new Runnable() { public void run() {
                try { startActivity(Intent.createChooser(send, "Share from Dazzle Diary")); }
                catch (ActivityNotFoundException ignored) { }
            }});
            return true;
        }

        /** Open the Diamond Art Club screen: sign in, then — from that one page —
         *  read colours, tick kits through DAC's API, read colours again. The
         *  result comes back to window.__dacSyncDone. */
        @JavascriptInterface
        public boolean dacSync(String kits, String tick, String legends) {
            mustBeOurPage();
            if (kits == null || tick == null || legends == null) return false;
            if (kits.length() + tick.length() + legends.length() > 512 * 1024) return false;
            final Intent go = new Intent(MainActivity.this, DacActivity.class)
                .putExtra(DacActivity.EXTRA_KITS, kits)
                .putExtra(DacActivity.EXTRA_TICK, tick)
                .putExtra(DacActivity.EXTRA_LEGENDS, legends);
            runOnUiThread(new Runnable() { @Override public void run() {
                try { startActivityForResult(go, DAC_SYNC); } catch (Exception e) { hand(null); }
            } });
            return true;
        }

        /** Read order history in an isolated DAC screen; return only a preview. */
        @JavascriptInterface
        public boolean dacOrders(String script) {
            mustBeOurPage();
            if (script == null || script.length() > 64 * 1024) return false;
            final Intent go = new Intent(MainActivity.this, DacOrdersActivity.class)
                .putExtra(DacOrdersActivity.EXTRA_SCRIPT, script);
            runOnUiThread(new Runnable() { @Override public void run() {
                try { startActivityForResult(go, DAC_ORDERS); }
                catch (Exception e) { handOrders(null); }
            } });
            return true;
        }

        /** Sign out of Diamond Art Club here: the only cookies this app keeps are
         *  that sign-in's, so this is all of them. */
        @JavascriptInterface
        public boolean dacForget() {
            mustBeOurPage();
            android.webkit.CookieManager c = android.webkit.CookieManager.getInstance();
            c.removeAllCookies(null);
            c.flush();
            return true;
        }

        /** Write a cover or photo. Path is "covers/x.jpg" or "photos/y.jpg". */
        @JavascriptInterface
        public boolean save(String path, String base64) {
            mustBeOurPage();
            try {
                File f = safe(path);
                if (f == null) return false;
                //noinspection ResultOfMethodCallIgnored
                f.getParentFile().mkdirs();
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                if (bytes.length > MAX_DOWNLOAD) return false;
                try (FileOutputStream out = new FileOutputStream(f)) { out.write(bytes); }
                if (path.startsWith("covers/")) thumbnails.forget(f);
                return true;
            } catch (Exception e) { return false; }
        }


        @JavascriptInterface
        public String beginBackup() {
            mustBeOurPage();
            if (Build.VERSION.SDK_INT >= 29) return backup.begin(null) ? "downloads" : null;
            runOnUiThread(new Runnable() { @Override public void run() {
                Intent pick = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("application/json").putExtra(Intent.EXTRA_TITLE, BackupDownload.NAME);
                try { startActivityForResult(pick, BACKUP_DOCUMENT); }
                catch (ActivityNotFoundException e) { backupChosen(null); }
            }});
            return "choose";
        }

        @JavascriptInterface
        public boolean backupText(String value) {
            mustBeOurPage();
            return backup.text(value);
        }

        @JavascriptInterface
        public boolean backupMedia(String path) {
            mustBeOurPage();
            if (path == null || !(path.startsWith("photos/") || path.startsWith("covers/own-"))
                    || path.indexOf('/', path.indexOf('/') + 1) != -1) return false;
            return backup.media(safe(path));
        }

        @JavascriptInterface
        public long finishBackup() {
            mustBeOurPage();
            return backup.finish();
        }

        @JavascriptInterface
        public void abortBackup() {
            mustBeOurPage();
            backup.abort();
        }

        /** WebView cannot perform downloads at all, so writes land here and go
         *  to the real Downloads folder via MediaStore (or app storage below
         *  API 29). Returns where it went, or null. */
        @JavascriptInterface
        public String saveDownload(String name, String base64, String mime) {
            mustBeOurPage();
            try {
                byte[] bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
                if (name == null || name.contains("/") || name.contains("..")) return null;
                if (android.os.Build.VERSION.SDK_INT >= 29) {
                    android.content.ContentValues v = new android.content.ContentValues();
                    v.put(android.provider.MediaStore.Downloads.DISPLAY_NAME, name);
                    v.put(android.provider.MediaStore.Downloads.MIME_TYPE,
                          mime == null ? "application/octet-stream" : mime);
                    v.put(android.provider.MediaStore.Downloads.IS_PENDING, 1);
                    android.net.Uri item = getContentResolver().insert(
                        android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                    if (item == null) return null;
                    java.io.OutputStream os = getContentResolver().openOutputStream(item);
                    if (os == null) return null;
                    os.write(bytes); os.close();
                    v.clear();
                    v.put(android.provider.MediaStore.Downloads.IS_PENDING, 0);
                    getContentResolver().update(item, v, null, null);
                    return "your Downloads folder";
                }
                java.io.File dir = android.os.Environment.getExternalStoragePublicDirectory(
                        android.os.Environment.DIRECTORY_DOWNLOADS);
                //noinspection ResultOfMethodCallIgnored
                dir.mkdirs();
                java.io.File out = new java.io.File(dir, name);
                try (java.io.FileOutputStream fo = new java.io.FileOutputStream(out)) { fo.write(bytes); }
                return "Downloads/" + name;
            } catch (Exception e) { return null; }
        }

        /**
         * Hand a picture to whatever the phone can send things with.
         *
         * A WebView has no Web Share API, so this is the only way a photograph
         * can leave the app. The image goes into MediaStore first — it needs a
         * content URI another app is allowed to read, and a FileProvider is not
         * available here: it lives in a support library, and this app has no
         * dependencies.
         */
        @JavascriptInterface
        public boolean sharePhoto(String path, final String title) {
            mustBeOurPage();
            File f = safe(path);
            if (f == null || !f.exists()) return false;
            try {
                byte[] bytes = new byte[(int) f.length()];
                try (java.io.FileInputStream in = new java.io.FileInputStream(f)) {
                    int read = 0;
                    while (read < bytes.length) {
                        int n = in.read(bytes, read, bytes.length - read);
                        if (n < 0) break;
                        read += n;
                    }
                }
                ContentValues v = new ContentValues();
                v.put(MediaStore.Images.Media.DISPLAY_NAME,
                      "dazzle-diary-" + System.currentTimeMillis() + ".jpg");
                v.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                final Uri item = getContentResolver().insert(
                        MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v);
                if (item == null) return false;
                java.io.OutputStream os = getContentResolver().openOutputStream(item);
                if (os == null) return false;
                os.write(bytes);
                os.close();

                final Intent send = new Intent(Intent.ACTION_SEND);
                send.setType("image/jpeg");
                send.putExtra(Intent.EXTRA_STREAM, item);
                if (title != null && title.length() > 0) send.putExtra(Intent.EXTRA_TEXT, title);
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                runOnUiThread(new Runnable() { @Override public void run() {
                    try { startActivity(Intent.createChooser(send, "Share this photo")); }
                    catch (Exception ignored) {}
                } });
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        /** The status and navigation bars are part of the app's surface, so they
         *  follow whatever theme the page settled on — including the in-app
         *  Light/Dark override, which no static theme can know about. */
        @JavascriptInterface
        public void setBarColor(final boolean dark) {
            mustBeOurPage();
            runOnUiThread(new Runnable() { @Override public void run() {
                try {
                    android.view.Window w = getWindow();
                    int bg   = dark ? 0xFF2A2320 : 0xFFFBF9F5;
                    int nav  = dark ? 0xFF352E29 : 0xFFFFFFFF;
                    w.setStatusBarColor(bg);
                    w.setNavigationBarColor(nav);
                    android.view.View v = w.getDecorView();
                    int flags = v.getSystemUiVisibility();
                    // dark text on a light bar, light text on a dark one
                    if (dark) flags &= ~android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                    else      flags |=  android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                    if (android.os.Build.VERSION.SDK_INT >= 26) {
                        if (dark) flags &= ~android.view.View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                        else      flags |=  android.view.View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                    }
                    v.setSystemUiVisibility(flags);
                } catch (Exception ignored) {}
            }});
        }
        /** WebView's prefers-color-scheme does not follow the phone, so the
         *  page asks us instead. */
        @JavascriptInterface
        public boolean isSystemDark() {
            mustBeOurPage();
            int mode = getResources().getConfiguration().uiMode
                     & android.content.res.Configuration.UI_MODE_NIGHT_MASK;
            return mode == android.content.res.Configuration.UI_MODE_NIGHT_YES;
        }

        @JavascriptInterface
        public boolean exists(String path) {
            mustBeOurPage();
            File f = safe(path);
            return f != null && f.exists();
        }

        @JavascriptInterface
        public boolean remove(String path) {
            mustBeOurPage();
            File f = safe(path);
            if (f == null || !f.delete()) return false;
            if (path.startsWith("covers/")) thumbnails.forget(f);
            return true;
        }

        private File safe(String path) {
            try {
                if (path == null || path.contains("..")) return null;
                if (!path.startsWith("covers/") && !path.startsWith("photos/")) return null;
                File f = new File(store, path);
                return f.getCanonicalPath().startsWith(store.getCanonicalPath()) ? f : null;
            } catch (IOException e) { return null; }
        }
    }

    /* ------------------------------------------------------------ plumbing */

    private static String[] extraMimes(WebChromeClient.FileChooserParams params) {
        LinkedHashSet<String> out = new LinkedHashSet<>();
        String[] accept = params == null ? null : params.getAcceptTypes();
        if (accept != null) for (String a : accept) {
            if (a == null) continue;
            for (String part : a.split(",")) {
                String t = part.trim().toLowerCase();
                if (t.isEmpty()) continue;
                if (t.equals(".csv") || t.equals("text/csv") || t.equals("text/comma-separated-values")) {
                    out.add("text/csv"); out.add("text/comma-separated-values");
                    out.add("application/csv"); out.add("text/plain");
                } else if (t.equals(".json") || t.equals("application/json")) {
                    out.add("application/json"); out.add("text/plain");
                } else if (t.startsWith(".")) out.add("application/octet-stream");
                else out.add(t);
            }
        }
        if (out.isEmpty()) out.add("*/*");
        return out.toArray(new String[0]);
    }

    private static String mimeFor(WebChromeClient.FileChooserParams params) {
        String[] m = extraMimes(params);
        if (m.length == 1) return m[0];
        String first = m[0];
        int slash = first.indexOf('/');
        String prefix = slash > 0 ? first.substring(0, slash) : first;
        for (String x : m) if (!x.startsWith(prefix + "/")) return "*/*";
        return prefix + "/*";
    }

    /* The DAC screen's result goes to the app as a JSON string; the app reads
       it as untrusted data. A cancelled sign-in comes back as null. */
    private void hand(String text) {
        if (web == null) return;
        String arg = text == null ? "null" : org.json.JSONObject.quote(text);
        web.evaluateJavascript("window.__dacSyncDone && window.__dacSyncDone(" + arg + ")", null);
    }

    private void handOrders(String text) {
        // Android can recreate the main activity while the DAC screen is open.
        // Wait for the packaged page before delivering its result callback.
        if (!appPageReady) {
            pendingOrdersResult = text;
            ordersResultPending = true;
            return;
        }
        ordersResultPending = false;
        pendingOrdersResult = null;
        String arg = text == null ? "null" : org.json.JSONObject.quote(text);
        web.evaluateJavascript("window.__dacOrdersDone && window.__dacOrdersDone(" + arg + ")", null);
    }

    @Override protected void onDestroy() {
        if (active.get() == this) active.clear();
        pageTrusted = false;
        backup.abort();
        super.onDestroy();
    }

    private void backupChosen(Uri uri) {
        if (!pageTrusted || Build.VERSION.SDK_INT >= 29) return;
        boolean ready = uri != null && backup.begin(uri);
        web.evaluateJavascript("window.__backupChosen && window.__backupChosen(" + ready + ")", null);
    }

    @Override protected void onActivityResult(int req, int result, Intent data) {
        if (req == BACKUP_DOCUMENT) {
            backupChosen(result == RESULT_OK && data != null ? data.getData() : null);
            return;
        }
        if (req == DAC_SYNC || req == DAC_ORDERS) {
            File f = new File(store, req == DAC_ORDERS ? DacOrdersActivity.RESULT_FILE : DacActivity.RESULT_FILE);
            String text = null;
            if (result == RESULT_OK && f.exists() && f.length() < (req == DAC_ORDERS ? 12 : 4) * 1024 * 1024) {
                try (java.io.FileInputStream in = new java.io.FileInputStream(f)) {
                    byte[] b = new byte[(int) f.length()];
                    int n = 0;
                    while (n < b.length) { int r = in.read(b, n, b.length - n); if (r < 0) break; n += r; }
                    text = new String(b, 0, n, java.nio.charset.StandardCharsets.UTF_8);
                } catch (IOException ignored) { text = null; }
            }
            //noinspection ResultOfMethodCallIgnored
            f.delete();
            if (req == DAC_ORDERS) handOrders(text); else hand(text);
            return;
        }
        if (req == FILE_CHOOSER) {
            Uri[] out = urisFrom(result, data);
            /* The camera writes to the file we handed it and comes back with no
               data at all, so an empty result plus a pending output means the
               photo was taken. A cancelled capture leaves an empty row behind,
               which is tidied up here rather than left in the gallery. */
            if (out == null && cameraOut != null) {
                if (result == RESULT_OK) out = new Uri[]{ cameraOut };
                else try { getContentResolver().delete(cameraOut, null, null); } catch (Exception ignored) {}
            }
            cameraOut = null;
            if (pendingFiles != null) { pendingFiles.onReceiveValue(out); pendingFiles = null; }
            return;
        }
        super.onActivityResult(req, result, data);
    }

    /* Offered alongside the file picker so a progress photo can be taken there
       and then. MediaStore rather than a FileProvider: this app has no
       dependencies, and FileProvider lives in a support library. */
    private Intent cameraIntent(WebChromeClient.FileChooserParams params) {
        String want = mimeFor(params);
        if (want != null && !want.startsWith("image/") && !want.equals("*/*")) return null;
        Intent take = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
        if (take.resolveActivity(getPackageManager()) == null) return null;
        try {
            ContentValues v = new ContentValues();
            v.put(MediaStore.Images.Media.DISPLAY_NAME, "dazzle-diary-" + System.currentTimeMillis() + ".jpg");
            v.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
            cameraOut = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v);
            if (cameraOut == null) return null;
            take.putExtra(MediaStore.EXTRA_OUTPUT, cameraOut);
            take.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            return take;
        } catch (Exception e) {
            // no camera, or no room to write: the picker on its own still works
            cameraOut = null;
            return null;
        }
    }

    private Uri[] urisFrom(int result, Intent data) {
        if (result != RESULT_OK || data == null) return null;
        android.content.ClipData clip = data.getClipData();
        if (clip != null && clip.getItemCount() > 0) {
            Uri[] out = new Uri[clip.getItemCount()];
            for (int i = 0; i < clip.getItemCount(); i++) out[i] = clip.getItemAt(i).getUri();
            return out;
        }
        if (data.getData() != null) return new Uri[]{ data.getData() };
        return null;
    }

    @Override public void onConfigurationChanged(android.content.res.Configuration c) {
        super.onConfigurationChanged(c);
        if (web != null) web.evaluateJavascript("window.__logbookThemeChanged && window.__logbookThemeChanged()", null);
    }

    @Override public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack(); else super.onBackPressed();
    }
}
