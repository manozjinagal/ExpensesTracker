package com.manoj.kharcha;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * Hosts the Kharcha web UI (assets/index.html) in a WebView.
 *
 * Bank SMS reach the app through Android's Share menu (ACTION_SEND text) or the
 * clipboard, so the app needs no SMS permission. (Play Protect blocks sideloaded
 * apps that request READ_SMS.) Everything stays on the device.
 */
public class MainActivity extends Activity {

    private WebView web;
    private volatile String pendingShare;
    private boolean pageLoaded;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        getWindow().setStatusBarColor(Color.parseColor("#0f0e0c"));
        getWindow().setNavigationBarColor(Color.parseColor("#0f0e0c"));

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0f0e0c"));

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
    }

    /** Methods callable from JavaScript as window.AndroidApp.* */
    private class AppBridge {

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
