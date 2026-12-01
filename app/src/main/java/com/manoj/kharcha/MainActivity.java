package com.manoj.kharcha;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.window.OnBackInvokedDispatcher;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/**
 * Wealfy (Play Store build) hosts the web UI (assets/index.html) in a WebView.
 *
 * Everything stays on the phone: the app has no internet permission. Bank SMS
 * arrive through Android's Share menu or the clipboard. Backups and Excel/CSV
 * exports go through Android's own file picker, so the user chooses where they
 * go (the phone, Google Drive, etc.).
 */
public class MainActivity extends Activity {

    private static final int REQ_SAVE = 51;
    private static final int REQ_OPEN = 52;
    private static final int MAX_OPEN_BYTES = 10 * 1024 * 1024;

    private WebView web;
    private volatile String pendingShare;
    private boolean pageLoaded;

    // A save waiting for the user to pick where it goes
    private String saveContent;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#07080b"));

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#07080b"));
        root.addView(web, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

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
                try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); } catch (Exception ignored) { }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageLoaded = true;
                deliverShare();
            }
        });

        setContentView(root);
        applyEdgeToEdge(root);
        registerBack();
        captureShare(getIntent());
        web.loadUrl("file:///android_asset/index.html");
    }

    /** Android 15+ draws apps edge to edge: keep the page clear of the status bar,
     *  navigation bar, camera cutout and keyboard. */
    private void applyEdgeToEdge(View root) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            root.setOnApplyWindowInsetsListener((v, insets) -> {
                Insets i = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            });
            WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) {
                // Light icons on the dark app background
                c.setSystemBarsAppearance(0, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
            }
        }
    }

    /** Back closes open sheets / the drawer first. Android 13+ uses the back callback
     *  (required for apps targeting Android 16); older versions use onBackPressed. */
    private void registerBack() {
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBack);
        }
    }

    private void handleBack() {
        web.evaluateJavascript("(window.handleBack && window.handleBack()) ? 'y' : 'n'", value -> {
            if (value == null || !value.contains("y")) finish();
        });
    }

    @Override
    public void onBackPressed() {
        handleBack();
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

    private void js(String fn, String... args) {
        StringBuilder sb = new StringBuilder("window." + fn + " && window." + fn + "(");
        for (int i = 0; i < args.length; i++) sb.append(i > 0 ? "," : "").append(args[i]);
        sb.append(")");
        web.evaluateJavascript(sb.toString(), null);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        Uri uri = (resultCode == RESULT_OK && data != null) ? data.getData() : null;

        if (requestCode == REQ_SAVE) {
            String content = saveContent;
            saveContent = null;
            if (uri == null || content == null) { js("onFileSaved", "false", "\"cancelled\""); return; }
            try (OutputStream os = getContentResolver().openOutputStream(uri, "wt")) {
                if (os == null) throw new Exception("Could not open the file");
                os.write(content.getBytes(StandardCharsets.UTF_8));
                js("onFileSaved", "true", JSONObject.quote(""));
            } catch (Exception e) {
                js("onFileSaved", "false", JSONObject.quote(String.valueOf(e.getMessage())));
            }
        } else if (requestCode == REQ_OPEN) {
            if (uri == null) { js("onFileOpened", "null", "\"cancelled\""); return; }
            try (InputStream in = getContentResolver().openInputStream(uri)) {
                if (in == null) throw new Exception("Could not open the file");
                ByteArrayOutputStream buf = new ByteArrayOutputStream();
                byte[] b = new byte[8192];
                int n, total = 0;
                while ((n = in.read(b)) > 0) {
                    total += n;
                    if (total > MAX_OPEN_BYTES) throw new Exception("File is too large");
                    buf.write(b, 0, n);
                }
                js("onFileOpened", JSONObject.quote(buf.toString("UTF-8")), "\"\"");
            } catch (Exception e) {
                js("onFileOpened", "null", JSONObject.quote(String.valueOf(e.getMessage())));
            }
        }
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

        /** Ask the user where to save a file (phone, Google Drive…); result in window.onFileSaved(ok, error). */
        @JavascriptInterface
        public void saveFile(final String name, final String mime, final String content) {
            runOnUiThread(() -> {
                saveContent = content;
                Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType(mime);
                i.putExtra(Intent.EXTRA_TITLE, name);
                try { startActivityForResult(i, REQ_SAVE); }
                catch (Exception e) { saveContent = null; js("onFileSaved", "false", JSONObject.quote("No file picker on this phone")); }
            });
        }

        /** Let the user pick a backup or CSV; text arrives in window.onFileOpened(text, error). */
        @JavascriptInterface
        public void openFile() {
            runOnUiThread(() -> {
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                i.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                        "application/json", "text/csv", "text/comma-separated-values",
                        "text/plain", "application/octet-stream"});
                try { startActivityForResult(i, REQ_OPEN); }
                catch (Exception e) { js("onFileOpened", "null", JSONObject.quote("No file picker on this phone")); }
            });
        }
    }
}
