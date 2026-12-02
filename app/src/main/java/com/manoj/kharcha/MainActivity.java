package com.manoj.kharcha;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Hosts the Kharcha web UI (assets/index.html) in a WebView.
 *
 * Bank SMS reach the app through Android's Share menu (ACTION_SEND text) or the
 * clipboard, so the app needs no SMS permission. (Play Protect blocks sideloaded
 * apps that request READ_SMS.) Expenses sync with the user's Google Sheet through
 * their own Apps Script web app (see apps-script/Code.gs).
 */
public class MainActivity extends Activity {

    private WebView web;
    private final ExecutorService net = Executors.newFixedThreadPool(2);
    private volatile String pendingShare;
    private boolean pageLoaded;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Bar colours come from the theme (values / values-night), which follows
        // the system light or dark setting, as does the page's prefers-color-scheme.
        int bg = getColor(R.color.bg);

        web = new WebView(this);
        web.setBackgroundColor(bg);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);   // localStorage holds all expense data
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);    // android_asset is still readable
        s.setAllowContentAccess(false);
        s.setTextZoom(100);

        web.addJavascriptInterface(new AppBridge(), "AndroidApp");
        web.setWebChromeClient(new WebChromeClient()); // enables confirm() dialogs
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if ("file".equals(uri.getScheme())) return false;
                // Any external link opens in the browser, never inside the app
                try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); } catch (Exception ignored) { }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageLoaded = true;
                deliverShare();
            }
        });

        setContentView(web);
        captureShare(getIntent());
        web.loadUrl("file:///android_asset/index.html");
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureShare(intent);
        deliverShare();
    }

    private void captureShare(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
        CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        if (text != null && text.length() > 0) pendingShare = text.toString();
    }

    /** Hand any shared text to the page; JS pulls it via AndroidApp.takeSharedText(). */
    private void deliverShare() {
        if (!pageLoaded || pendingShare == null) return;
        web.evaluateJavascript(
                "window.onSharedText && window.onSharedText(AndroidApp.takeSharedText())", null);
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(window.handleBack && window.handleBack()) ? 'y' : 'n'", value -> {
            if (value == null || !value.contains("y")) finish();
        });
    }

    @Override
    protected void onPause() {
        super.onPause();
        web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        web.evaluateJavascript("window.onAppResume && window.onAppResume()", null);
    }

    @Override
    protected void onDestroy() {
        net.shutdownNow();
        super.onDestroy();
    }

    /**
     * POST a JSON body to a Google Apps Script web app and return the response text.
     * Apps Script answers with a 302 to googleusercontent.com, which must be fetched with GET.
     */
    private static String[] postFollowingRedirects(String url, String body) throws Exception {
        String method = "POST";
        for (int hop = 0; hop < 6; hop++) {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(20000);
            c.setReadTimeout(60000);
            c.setRequestMethod(method);
            if ("POST".equals(method)) {
                byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "text/plain;charset=utf-8");
                c.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream os = c.getOutputStream()) { os.write(bytes); }
            }
            int code = c.getResponseCode();
            if (code >= 300 && code < 400) {
                String loc = c.getHeaderField("Location");
                c.disconnect();
                if (loc == null) throw new Exception("Redirect without location");
                url = new URL(new URL(url), loc).toString();
                method = "GET";
                continue;
            }
            InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            if (in != null) {
                byte[] b = new byte[8192];
                int n;
                while ((n = in.read(b)) > 0) buf.write(b, 0, n);
                in.close();
            }
            c.disconnect();
            return new String[]{String.valueOf(code), buf.toString("UTF-8")};
        }
        throw new Exception("Too many redirects");
    }

    /** Methods callable from JavaScript as window.AndroidApp.* */
    /** Colour the status and navigation bars for the app's chosen theme
     *  (Settings > Appearance), which can differ from the phone's own setting. */
    @SuppressWarnings("deprecation")
    private void applyBars(boolean dark) {
        int bg = dark ? 0xFF000000 : 0xFFF2F2F7;
        Window w = getWindow();
        w.setStatusBarColor(bg);
        w.setNavigationBarColor(bg);
        w.getDecorView().setBackgroundColor(bg);
        web.setBackgroundColor(bg);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController c = w.getInsetsController();
            if (c != null) {
                int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                c.setSystemBarsAppearance(dark ? 0 : light, light);
            }
        } else {
            View d = w.getDecorView();
            int f = d.getSystemUiVisibility();
            int light = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                    | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR : 0);
            d.setSystemUiVisibility(dark ? (f & ~light) : (f | light));
        }
    }

    private class AppBridge {

        @JavascriptInterface
        public void setBars(final boolean dark) {
            runOnUiThread(() -> applyBars(dark));
        }

        /** Async POST; result arrives in window.__httpDone(id, status, text). Only https Apps Script URLs. */
        @JavascriptInterface
        public void http(final int id, final String url, final String body) {
            net.execute(() -> {
                String status, text;
                try {
                    if (url == null || !url.startsWith("https://script.google.com/")) {
                        throw new Exception("Not a Google Apps Script link");
                    }
                    String[] r = postFollowingRedirects(url, body == null ? "" : body);
                    status = r[0];
                    text = r[1];
                } catch (Exception e) {
                    status = "0";
                    text = e.getClass().getSimpleName().contains("UnknownHost")
                            ? "No internet connection" : String.valueOf(e.getMessage());
                }
                final String js = "window.__httpDone && window.__httpDone(" + id + "," + status + ","
                        + JSONObject.quote(text) + ")";
                runOnUiThread(() -> web.evaluateJavascript(js, null));
            });
        }

        @JavascriptInterface
        public void openUrl(final String url) {
            runOnUiThread(() -> {
                try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (Exception ignored) { }
            });
        }

        @JavascriptInterface
        public String takeSharedText() {
            String t = pendingShare;
            pendingShare = null;
            return t == null ? "" : t;
        }

        @JavascriptInterface
        public String getClipboard() {
            try {
                ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                ClipData clip = cm == null ? null : cm.getPrimaryClip();
                if (clip == null || clip.getItemCount() == 0) return "";
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < clip.getItemCount(); i++) {
                    CharSequence t = clip.getItemAt(i).coerceToText(MainActivity.this);
                    if (t != null) sb.append(sb.length() > 0 ? "\n\n" : "").append(t);
                }
                return sb.toString();
            } catch (Exception e) {
                return "";
            }
        }
    }
}
