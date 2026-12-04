package ua.school.infoklas.tv;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * ІнфоКлас ТВ — екран телевізора в класі.
 * Відкриває сторінку /tv сервера школи на весь екран: презентація вчителя, відео, «Мій екран»,
 * «Виконуємо разом», а між показами — годинник і тема уроку. Екран не гасне, після збою мережі
 * додаток сам перепідключається. Кнопка «Назад» або «Меню» на пульті — налаштування.
 */
public class MainActivity extends Activity {
    static final String PREFS = "infoklas_tv";
    private static final String SETUP = "file:///android_asset/setup.html";
    private static final String OFFLINE = "file:///android_asset/offline.html";

    private WebView web;
    private SharedPreferences prefs;
    private final Handler ui = new Handler(Looper.getMainLooper());

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0B1020"));
        setContentView(web);
        hideSystemUi();

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);   // відео вчителя грає одразу, зі звуком
        s.setAllowFileAccess(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        s.setUserAgentString(s.getUserAgentString() + " InfoKlasTV/1.0");
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
        web.addJavascriptInterface(new Bridge(), "InfoKlasTV");
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                String u = req.getUrl().toString();
                String server = prefs.getString("server", "");
                return !(u.startsWith("file:///android_asset/") || (!server.isEmpty() && u.startsWith(server)));
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) {
                    view.loadUrl(OFFLINE + "?server=" + Uri.encode(prefs.getString("server", "")) + "&err=" + Uri.encode(String.valueOf(err.getDescription())));
                }
            }
        });

        String server = prefs.getString("server", null);
        web.loadUrl(server == null ? SETUP : server + "/tv");
    }

    private void hideSystemUi() {
        web.setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    @Override public void onWindowFocusChanged(boolean hasFocus) { super.onWindowFocusChanged(hasFocus); if (hasFocus) hideSystemUi(); }
    @Override protected void onPause() { super.onPause(); CookieManager.getInstance().flush(); }

    private boolean onSetupPage() { String u = web.getUrl(); return u != null && u.startsWith("file:///android_asset/"); }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if ((keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_MENU) && !onSetupPage()) { showMenu(); return true; }
        if (keyCode == KeyEvent.KEYCODE_BACK && onSetupPage() && prefs.getString("server", null) != null && web.getUrl().startsWith(SETUP)) {
            web.loadUrl(prefs.getString("server", "") + "/tv"); return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    private void showMenu() {
        String server = prefs.getString("server", "—");
        new AlertDialog.Builder(this)
                .setTitle("ІнфоКлас ТВ · " + server)
                .setItems(new CharSequence[]{"🔄  Оновити екран", "🌐  Змінити адресу сервера", "🔌  Підключити заново (новий код)", "⏏  Вийти з додатку"}, (d, which) -> {
                    if (which == 0) web.reload();
                    else if (which == 1) web.loadUrl(SETUP + "?current=" + Uri.encode(prefs.getString("server", "")));
                    else if (which == 2) { CookieManager.getInstance().removeAllCookies(v -> web.loadUrl(prefs.getString("server", "") + "/tv")); }
                    else finish();
                })
                .show();
    }

    // ---------- Пошук сервера в мережі школи (щоб не набирати адресу пультом) ----------
    private static List<String> localSubnets() {
        List<String> out = new ArrayList<>();
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                for (InterfaceAddress ia : ni.getInterfaceAddresses()) {
                    InetAddress a = ia.getAddress();
                    if (!(a instanceof Inet4Address) || a.isLoopbackAddress() || a.isLinkLocalAddress()) continue;
                    String ip = a.getHostAddress();
                    String prefix = ip.substring(0, ip.lastIndexOf('.') + 1);
                    if (!out.contains(prefix)) out.add(prefix);
                }
            }
        } catch (Exception ignored) { }
        return out;
    }

    private static boolean isInfoKlas(String base) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(base + "/tv").openConnection();
            c.setConnectTimeout(700); c.setReadTimeout(1500);
            if (c.getResponseCode() != 200) return false;
            byte[] buf = new byte[2048];
            InputStream in = c.getInputStream();
            int n = in.read(buf);
            return n > 0 && new String(buf, 0, n, "UTF-8").contains("ІнфоКлас");
        } catch (Exception e) { return false; } finally { if (c != null) c.disconnect(); }
    }

    private class Bridge {
        @JavascriptInterface public String server() { return prefs.getString("server", ""); }
        @JavascriptInterface public boolean autostart() { return prefs.getBoolean("autostart", true); }

        @JavascriptInterface public void saveServer(String url, boolean autostart) {
            String u = url == null ? "" : url.trim();
            if (u.isEmpty()) return;
            if (!u.startsWith("http://") && !u.startsWith("https://")) u = "http://" + u;
            if (!u.matches("^https?://[^/]+:\\d+.*") && u.startsWith("http://") && !u.substring(7).contains(":")) u = u + ":3000";
            while (u.endsWith("/")) u = u.substring(0, u.length() - 1);
            final String fu = u;
            prefs.edit().putString("server", fu).putBoolean("autostart", autostart).apply();
            ui.post(() -> { web.clearHistory(); web.loadUrl(fu + "/tv"); });
        }

        @JavascriptInterface public void reload() {
            ui.post(() -> { String s = prefs.getString("server", null); web.loadUrl(s != null ? s + "/tv" : SETUP); });
        }
        @JavascriptInterface public void changeServer() {
            ui.post(() -> web.loadUrl(SETUP + "?current=" + Uri.encode(prefs.getString("server", ""))));
        }

        /** Шукає сервер ІнфоКлас (порт 3000 і 80) у локальній мережі; результат — у JS: onFound(url) / onFound('') */
        @JavascriptInterface public void scan() {
            new Thread(() -> {
                AtomicReference<String> found = new AtomicReference<>("");
                ExecutorService pool = Executors.newFixedThreadPool(48);
                for (String prefix : localSubnets()) {
                    for (int port : new int[]{3000, 80}) {
                        for (int i = 1; i < 255; i++) {
                            final String base = "http://" + prefix + i + (port == 80 ? "" : ":" + port);
                            pool.execute(() -> { if (found.get().isEmpty() && isInfoKlas(base)) found.compareAndSet("", base); });
                        }
                    }
                }
                pool.shutdown();
                try { pool.awaitTermination(40, TimeUnit.SECONDS); } catch (InterruptedException ignored) { }
                final String r = found.get();
                ui.post(() -> web.evaluateJavascript("window.onFound && onFound(" + org.json.JSONObject.quote(r) + ")", null));
            }).start();
        }

        // повідомлення зі сторінки /tv (стан підключення) — поки лише для майбутнього використання
        @JavascriptInterface public void status(String s) { }
        @JavascriptInterface public void paired(String s) { CookieManager.getInstance().flush(); }
        @JavascriptInterface public void unpaired(String s) { }
    }
}
