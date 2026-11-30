package com.manoj.kharcha;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;
import android.provider.Telephony;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Hosts the Kharcha web UI (assets/index.html) in a WebView and exposes a small
 * JavaScript bridge, window.AndroidSMS, so the page can read bank SMS on-device.
 * SMS content never leaves the phone: it is only handed to the local page.
 */
public class MainActivity extends Activity {

    private static final int REQ_SMS = 42;
    private static final int MAX_MESSAGES = 1000;

    private WebView web;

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

        web.addJavascriptInterface(new SmsBridge(), "AndroidSMS");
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
        });

        setContentView(web);
        if (savedInstanceState != null) {
            web.restoreState(savedInstanceState);
        } else {
            web.loadUrl("file:///android_asset/index.html");
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(window.handleBack && window.handleBack()) ? 'y' : 'n'", value -> {
            if (value == null || !value.contains("y")) MainActivity.super.onBackPressed();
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

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode != REQ_SMS) return;
        boolean granted = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        web.evaluateJavascript("window.onSmsPermission && window.onSmsPermission(" + granted + ")", null);
    }

    private boolean hasSmsPermission() {
        return checkSelfPermission(Manifest.permission.READ_SMS) == PackageManager.PERMISSION_GRANTED;
    }

    /** Methods callable from JavaScript as window.AndroidSMS.*  */
    private class SmsBridge {

        @JavascriptInterface
        public boolean hasPermission() {
            return hasSmsPermission();
        }

        @JavascriptInterface
        public void requestPermission() {
            runOnUiThread(() -> {
                if (hasSmsPermission()) {
                    web.evaluateJavascript("window.onSmsPermission && window.onSmsPermission(true)", null);
                } else {
                    requestPermissions(new String[]{Manifest.permission.READ_SMS}, REQ_SMS);
                }
            });
        }

        @JavascriptInterface
        public void openAppSettings() {
            runOnUiThread(() -> {
                Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.fromParts("package", getPackageName(), null));
                startActivity(i);
            });
        }

        /** Inbox messages from the last {@code days} days, newest first, as a JSON array. */
        @JavascriptInterface
        public String readSms(int days) {
            JSONArray out = new JSONArray();
            if (!hasSmsPermission()) return out.toString();

            long since = System.currentTimeMillis() - Math.max(1, days) * 86_400_000L;
            String[] cols = {Telephony.Sms._ID, Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE};

            try (Cursor c = getContentResolver().query(
                    Telephony.Sms.Inbox.CONTENT_URI, cols,
                    Telephony.Sms.DATE + " >= ?", new String[]{String.valueOf(since)},
                    Telephony.Sms.DATE + " DESC")) {
                if (c == null) return out.toString();
                int count = 0;
                while (c.moveToNext() && count < MAX_MESSAGES) {
                    JSONObject o = new JSONObject();
                    o.put("id", c.getLong(0));
                    o.put("address", c.isNull(1) ? "" : c.getString(1));
                    o.put("body", c.isNull(2) ? "" : c.getString(2));
                    o.put("date", c.getLong(3));
                    out.put(o);
                    count++;
                }
            } catch (Exception e) {
                // Return whatever was read; the page shows "no transactions found"
            }
            return out.toString();
        }
    }
}
