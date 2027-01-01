package com.comfydraw.mobile;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.RouteInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.system.Os;
import android.util.Base64;
import android.view.KeyEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebResourceRequest;
import android.widget.Toast;

import java.io.InputStream;
import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.KeyStore;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends Activity {

    private WebView webView;
    private Thread discoveryThread;
    private static final int STUDIO_PORT = 17965;
    private static final String APPEARANCE_PREFS = "comfydraw_appearance";
    private static final int REQ_STORAGE = 1001;
    private static final int REQ_FILE = 1002;
    private static final int REQ_EXPORT_WORLDBOOK = 1003;
    private String pendingWorldbook;
    private static final String VAULT_PREFS = "comfydraw_secure_v1";
    private static final String VAULT_API_ENTRY = "comfydraw_api_key";
    private static final String VAULT_LLM_ENTRY = "llm_api_key";
    private static final String VAULT_STUDIO_ENTRY = "studio_remote_v1";
    private static final String VAULT_KEY_ALIAS = "comfydraw_vault_aes_v1";
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";

    private ValueCallback<Uri[]> pendingFileCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                | WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        window.clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS
                | WindowManager.LayoutParams.FLAG_TRANSLUCENT_NAVIGATION);

        webView = new WebView(this);
        // Restore the last theme before the bundled page paints.
        SharedPreferences appearance = getSharedPreferences(APPEARANCE_PREFS, MODE_PRIVATE);
        applyThemeColors(appearance.getInt("background", getColor(R.color.studio_background)),
                appearance.getBoolean("light", false));

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        // The bundled file page still needs cross-origin fetches for user-configured APIs;
        // external pages and frames are kept out of this bridge-enabled WebView below.
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setTextZoom(100);

        webView.addJavascriptInterface(new Bridge(), "AndroidBridge");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleWebNavigation(request == null || request.getUrl() == null
                        ? "" : request.getUrl().toString());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleWebNavigation(url);
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                android.util.Log.d("ComfyDraw", cm.message() + " @" + cm.lineNumber());
                return true;
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (pendingFileCallback != null) pendingFileCallback.onReceiveValue(null);
                pendingFileCallback = callback;
                try {
                    Intent intent = params.createIntent();
                    if (intent == null) intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    }
                    startActivityForResult(intent, REQ_FILE);
                    return true;
                } catch (Exception e) {
                    pendingFileCallback = null;
                    if (callback != null) callback.onReceiveValue(null);
                    Toast.makeText(MainActivity.this, "无法打开系统文件选择器", Toast.LENGTH_SHORT).show();
                    return true;
                }
            }
        });

        webView.loadUrl("file:///android_asset/index.html");
        setContentView(webView);
    }

    private void applyThemeColors(int background, boolean light) {
        Window window = getWindow();
        // Match the surface exposed while the WebView resizes for the keyboard.
        window.setBackgroundDrawable(new ColorDrawable(background));
        webView.setBackgroundColor(background);
        window.setStatusBarColor(background);
        // Android 6–7 only has white navigation icons. Preserve the hue but darken
        // the navigation bar in light themes to keep those buttons legible.
        int navigation = light && Build.VERSION.SDK_INT < 26
                ? Color.rgb(Color.red(background) / 3, Color.green(background) / 3,
                        Color.blue(background) / 3) : background;
        window.setNavigationBarColor(navigation);
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                int bars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(light ? bars : 0, bars);
                return;
            }
        }
        View decor = window.getDecorView();
        int icons = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (Build.VERSION.SDK_INT >= 26) icons |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        int flags = decor.getSystemUiVisibility();
        decor.setSystemUiVisibility(light ? flags | icons : flags & ~icons);
    }

    // The app's bundled file page is the only page allowed to stay in the WebView,
    // because that page has access to AndroidBridge. Open ordinary web links in the
    // system browser so a remote origin never inherits the native bridge.
    private boolean handleWebNavigation(String rawUrl) {
        if (rawUrl == null || rawUrl.length() == 0) return true;
        Uri uri;
        try { uri = Uri.parse(rawUrl); }
        catch (Exception e) { return true; }
        String scheme = uri.getScheme();
        if (scheme == null) return true;
        if ("file".equalsIgnoreCase(scheme)) {
            String path = uri.getPath();
            return uri.getAuthority() != null || path == null ||
                    !path.startsWith("/android_asset/") || path.contains("/../") || path.endsWith("/..");
        }
        if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (Exception e) {
                Toast.makeText(this, "无法打开外部链接", Toast.LENGTH_SHORT).show();
            }
        }
        // Block content:, intent:, javascript:, and other schemes from navigating here.
        return true;
    }

    // ==================== 权限 ====================
    private boolean needStoragePermission() {
        if (Build.VERSION.SDK_INT >= 29) return false;   // Android 10+ 不需要
        if (Build.VERSION.SDK_INT < 23) return false;    // Android 6 以下安装时给
        return checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                != PackageManager.PERMISSION_GRANTED;
    }

    private void requestStorageThen(Runnable after) {
        if (!needStoragePermission()) { after.run(); return; }
        requestPermissions(
            new String[]{
                Manifest.permission.WRITE_EXTERNAL_STORAGE,
                Manifest.permission.READ_EXTERNAL_STORAGE
            }, REQ_STORAGE);
        // 结果在 onRequestPermissionsResult 里处理
        afterGrant = after;
    }

    private Runnable afterGrant;

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code != REQ_STORAGE) return;

        boolean granted = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        if (granted && afterGrant != null) {
            afterGrant.run();
        } else if (!granted) {
            Toast.makeText(this, "没有存储权限，保存不了", Toast.LENGTH_LONG).show();
        }
        afterGrant = null;
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_EXPORT_WORLDBOOK) {
            final String json = pendingWorldbook;
            pendingWorldbook = null;
            if (resultCode != RESULT_OK) return;
            final Uri uri = data != null ? data.getData() : null;
            if (uri == null || json == null) {
                Toast.makeText(this, "未能保存文件，请重新导出", Toast.LENGTH_LONG).show();
                return;
            }
            new Thread(new Runnable() {
                @Override public void run() {
                    try {
                        OutputStream out = getContentResolver().openOutputStream(uri, "wt");
                        if (out == null) throw new java.io.IOException();
                        try {
                            out.write(json.getBytes("UTF-8"));
                        } finally { out.close(); }
                        runOnUiThread(new Runnable() { @Override public void run() { Toast.makeText(MainActivity.this, "文件已导出", Toast.LENGTH_SHORT).show(); } });
                    } catch (Exception e) {
                        runOnUiThread(new Runnable() { @Override public void run() { Toast.makeText(MainActivity.this, "导出失败，请检查保存位置与可用空间", Toast.LENGTH_LONG).show(); } });
                    }
                }
            }, "worldbook-export").start();
            return;
        }
        if (requestCode == REQ_FILE) {
            if (pendingFileCallback != null) {
                Uri[] result = null;
                if (resultCode == RESULT_OK && data != null) {
                    // 部分相册即使只选一张，也只通过 ClipData 返回 URI。
                    ClipData clip = data.getClipData();
                    if (clip != null && clip.getItemCount() > 0) {
                        java.util.ArrayList<Uri> selected = new java.util.ArrayList<>();
                        for (int i = 0; i < clip.getItemCount(); i++) {
                            Uri uri = clip.getItemAt(i).getUri();
                            if (uri != null && !selected.contains(uri)) selected.add(uri);
                        }
                        if (!selected.isEmpty()) result = selected.toArray(new Uri[0]);
                    }
                    if (result == null) result = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
                }
                ValueCallback<Uri[]> callback = pendingFileCallback;
                pendingFileCallback = null;
                callback.onReceiveValue(result);
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    // A phone acting as an access point has a local interface but often no
    // corresponding ConnectivityManager Network. Keep both sources of links.
    private static final class StudioLan {
        final InetAddress local;
        final int mask;
        final Network network;
        InetAddress gateway;
        DatagramSocket socket;

        private StudioLan(InetAddress local, int prefix, Network network) {
            this.local = local;
            this.mask = -1 << (32 - prefix);
            this.network = network;
        }

        static void add(Map<InetAddress, StudioLan> links, InetAddress ip, int prefix, Network network) {
            if (!(ip instanceof Inet4Address) || !ip.isSiteLocalAddress() ||
                    prefix < 8 || prefix > 30 || links.containsKey(ip)) return;
            links.put(ip, new StudioLan(ip, prefix, network));
        }

        private static int bits(InetAddress address) {
            return ByteBuffer.wrap(address.getAddress()).getInt();
        }

        boolean contains(InetAddress peer) {
            if (!(peer instanceof Inet4Address) || !peer.isSiteLocalAddress() || peer.equals(local)) return false;
            int ip = bits(peer);
            return ((ip ^ bits(local)) & mask) == 0 && (ip & ~mask) != 0 && (ip | mask) != -1;
        }

        void send(byte[] query, boolean limited) {
            try {
                InetAddress broadcast = InetAddress.getByAddress(ByteBuffer.allocate(4)
                        .putInt(limited ? -1 : bits(local) | ~mask).array());
                if (limited || broadcast.isSiteLocalAddress())
                    socket.send(new DatagramPacket(query, query.length, broadcast, STUDIO_PORT));
            } catch (Exception ignored) { }
            if (gateway != null) {
                try { socket.send(new DatagramPacket(query, query.length, gateway, STUDIO_PORT)); }
                catch (Exception ignored) { }
            }
        }
    }

    private Map<InetAddress, StudioLan> studioLinks() {
        Map<InetAddress, StudioLan> links = new LinkedHashMap<>();
        Set<String> excluded = new HashSet<>();
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            for (Network network : cm.getAllNetworks()) {
                NetworkCapabilities caps = cm.getNetworkCapabilities(network);
                LinkProperties props = cm.getLinkProperties(network);
                if (caps == null || props == null) continue;
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ||
                        caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                    excluded.add(props.getInterfaceName());
                    continue;
                }
                if (!caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) continue;
                for (LinkAddress address : props.getLinkAddresses()) {
                    StudioLan.add(links, address.getAddress(), address.getPrefixLength(), network);
                    StudioLan link = links.get(address.getAddress());
                    if (link == null) continue;
                    for (RouteInfo route : props.getRoutes()) {
                        if (route.isDefaultRoute() && link.contains(route.getGateway()))
                            link.gateway = route.getGateway();
                    }
                }
            }
        } catch (Exception ignored) { }
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface nic = interfaces.nextElement();
                try {
                    if (!nic.isUp() || nic.isLoopback() || nic.isPointToPoint() ||
                            excluded.contains(nic.getName())) continue;
                    for (InterfaceAddress address : nic.getInterfaceAddresses())
                        StudioLan.add(links, address.getAddress(), address.getNetworkPrefixLength(), null);
                } catch (Exception ignored) { }
            }
        } catch (Exception ignored) { }
        return links;
    }

    private void findStudios(JSONArray found, JSONArray gateways) {
        Map<InetAddress, StudioLan> links = studioLinks();
        Set<InetAddress> seen = new HashSet<>();
        String nonce = UUID.randomUUID().toString().replace("-", "");
        byte[] query = ("HUIHUA-STUDIO/1 DISCOVER " + nonce).getBytes(StandardCharsets.US_ASCII);
        String prefix = "HUIHUA-STUDIO/1 HERE " + nonce + " ";
        DatagramPacket packet = new DatagramPacket(new byte[128], 128);
        try {
            for (StudioLan link : links.values()) {
                if (link.gateway != null) gateways.put(link.gateway.getHostAddress() + ":" + STUDIO_PORT);
                try {
                    link.socket = new DatagramSocket(null);
                    if (link.network != null) link.network.bindSocket(link.socket);
                    link.socket.bind(new java.net.InetSocketAddress(link.local, 0));
                    link.socket.setBroadcast(true);
                    link.socket.setSoTimeout(80);
                } catch (Exception e) {
                    if (link.socket != null) link.socket.close();
                    link.socket = null;
                }
            }
            long start = SystemClock.elapsedRealtime();
            long end = start + 2400;
            for (int round = 0; round < 3 && !Thread.currentThread().isInterrupted(); round++) {
                boolean active = false;
                for (StudioLan link : links.values()) {
                    if (link.socket == null) continue;
                    active = true;
                    link.send(query, round == 2);
                }
                if (!active) return;
                long until = Math.min(end, start + (round + 1) * 800);
                while (SystemClock.elapsedRealtime() < until) {
                    for (StudioLan link : links.values()) {
                        if (Thread.currentThread().isInterrupted() || SystemClock.elapsedRealtime() >= end) return;
                        if (link.socket == null) continue;
                        try {
                            packet.setLength(packet.getData().length);
                            link.socket.receive(packet);
                            InetAddress peer = packet.getAddress();
                            if (!link.contains(peer) ||
                                    seen.contains(peer) || packet.getLength() != prefix.length() + 16) continue;
                            String reply = new String(packet.getData(), 0, packet.getLength(), StandardCharsets.US_ASCII);
                            if (!reply.startsWith(prefix)) continue;
                            String fingerprint = reply.substring(prefix.length());
                            if (!fingerprint.matches("[0-9A-F]{16}")) continue;
                            seen.add(peer);
                            found.put(new JSONObject().put("host", peer.getHostAddress() + ":" + STUDIO_PORT)
                                    .put("fingerprint", fingerprint));
                            if (found.length() >= 32) return;
                            end = Math.min(end, SystemClock.elapsedRealtime() + 450);
                        } catch (SocketTimeoutException ignored) {
                        } catch (Exception e) {
                            link.socket.close();
                            link.socket = null;
                        }
                    }
                }
            }
        } finally {
            for (StudioLan link : links.values()) if (link.socket != null) link.socket.close();
        }
    }

    // ==================== JS 桥接 ====================
    private class Bridge {

        @JavascriptInterface
        public void exportWorldbook(final String filename, final String json) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (isFinishing() || isDestroyed()) return;
                    if (pendingWorldbook != null || json == null || json.isEmpty()) {
                        Toast.makeText(MainActivity.this, "请先完成当前导出并检查文件内容", Toast.LENGTH_SHORT).show();
                        return;
                    }
                    pendingWorldbook = json;
                    try {
                        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                                .addCategory(Intent.CATEGORY_OPENABLE)
                                .setType("application/json")
                                .putExtra(Intent.EXTRA_TITLE, filename);
                        startActivityForResult(intent, REQ_EXPORT_WORLDBOOK);
                    } catch (Exception e) {
                        pendingWorldbook = null;
                        Toast.makeText(MainActivity.this, "无法打开系统保存窗口", Toast.LENGTH_LONG).show();
                    }
                }
            });
        }

        @JavascriptInterface
        public String getLocalIpv4() {
            StringBuilder result = new StringBuilder();
            try {
                java.util.Enumeration<java.net.NetworkInterface> interfaces = java.net.NetworkInterface.getNetworkInterfaces();
                while (interfaces != null && interfaces.hasMoreElements()) {
                    java.net.NetworkInterface network = interfaces.nextElement();
                    if (!network.isUp() || network.isLoopback()) continue;
                    java.util.Enumeration<java.net.InetAddress> addresses = network.getInetAddresses();
                    while (addresses.hasMoreElements()) {
                        java.net.InetAddress address = addresses.nextElement();
                        if (!(address instanceof java.net.Inet4Address) || address.isLoopbackAddress()) continue;
                        String ip = address.getHostAddress();
                        if (ip == null || !(ip.startsWith("10.") || ip.startsWith("192.168.") || ip.matches("172\\.(1[6-9]|2[0-9]|3[01])\\..*"))) continue;
                        if (result.length() > 0) result.append(',');
                        result.append(ip);
                    }
                }
            } catch (Exception ignored) { }
            return result.toString();
        }

        @JavascriptInterface
        public synchronized void discoverStudio(final String requestId) {
            if (requestId == null || !requestId.matches("[0-9]{1,12}")) return;
            Thread previous = discoveryThread;
            if (previous != null) previous.interrupt();
            final Thread[] taskRef = new Thread[1];
            final Thread task = new Thread(new Runnable() {
                @Override public void run() {
                    JSONArray studios = new JSONArray();
                    JSONArray gateways = new JSONArray();
                    try { findStudios(studios, gateways); }
                    catch (Exception ignored) { }
                    final String callback = "window.onStudioDiscovery&&window.onStudioDiscovery(" +
                            requestId + "," + studios.toString() + "," + gateways.toString() + ")";
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            if (taskRef[0].isInterrupted() || isFinishing() || isDestroyed() ||
                                    webView == null || discoveryThread != taskRef[0]) return;
                            webView.evaluateJavascript(callback, null);
                        }
                    });
                }
            }, "studio-discovery");
            taskRef[0] = task;
            discoveryThread = task;
            task.setDaemon(true);
            task.start();
        }
        @JavascriptInterface
        public void setThemeColors(String backgroundHex, boolean light) {
            if (backgroundHex == null || !backgroundHex.matches("#[0-9a-fA-F]{6}")) return;
            final int background = Color.parseColor(backgroundHex);
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (isFinishing() || isDestroyed()) return;
                    applyThemeColors(background, light);
                    getSharedPreferences(APPEARANCE_PREFS, MODE_PRIVATE).edit()
                            .putInt("background", background).putBoolean("light", light).apply();
                }
            });
        }

        // 完整生成历史保存在应用私有文件中，不受 WebView localStorage 容量和条数限制。
        // 空串只表示首次使用。异常返回非 JSON 哨兵，前端进入只读模式。
        @JavascriptInterface
        public synchronized String loadGenerationHistory() {
            return readHistory(generationHistoryFile());
        }

        @JavascriptInterface
        public synchronized String loadGenerationHistoryBackup() {
            return readHistory(historyBackupFile(generationHistoryFile()));
        }

        private File historyBackupFile(File file) {
            return new File(file.getParentFile(), file.getName() + ".bak");
        }

        @JavascriptInterface
        public synchronized String loadArtistLabHistory() {
            return readHistory(new File(artistLabCacheDir(), "history.json"));
        }

        private String readHistory(File file) {
            if (!file.exists()) return "";
            if (!file.isFile()) return "#unreadable";
            FileInputStream in = null;
            try {
                in = new FileInputStream(file);
                java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
                byte[] buffer = new byte[8192];
                int n;
                while ((n = in.read(buffer)) != -1) out.write(buffer, 0, n);
                String json = new String(out.toByteArray(), "UTF-8");
                new JSONArray(json); // reject a partial/corrupt file and allow localStorage recovery
                return json;
            } catch (Exception e) {
                android.util.Log.w("ComfyDraw", "读取生成历史失败", e);
                return "#unreadable";
            } finally {
                if (in != null) try { in.close(); } catch (Exception ignored) { }
            }
        }

        @JavascriptInterface
        public synchronized boolean saveGenerationHistory(String json) {
            File file = generationHistoryFile();
            if (!writeHistory(file, json)) return false;
            // Keep the latest complete snapshot separately. Never rotate a damaged file
            // over the last good recovery copy; an interrupted backup leaves it intact.
            writeHistory(historyBackupFile(file), json);
            return true;
        }

        @JavascriptInterface
        public synchronized boolean saveArtistLabHistory(String json) {
            return writeHistory(new File(artistLabCacheDir(), "history.json"), json);
        }

        private boolean writeHistory(File dest, String json) {
            if (json == null) return false;
            File temp = new File(dest.getParentFile(), dest.getName() + ".tmp");
            FileOutputStream out = null;
            try {
                new JSONArray(json); // history must remain a JSON array
                byte[] bytes = json.getBytes("UTF-8");
                out = new FileOutputStream(temp, false);
                out.write(bytes);
                out.flush();
                out.getFD().sync();
                out.close();
                out = null;
                // Same-directory rename atomically replaces the prior complete snapshot.
                Os.rename(temp.getAbsolutePath(), dest.getAbsolutePath());
                return true;
            } catch (Exception e) {
                android.util.Log.w("ComfyDraw", "保存生成历史失败", e);
                try { temp.delete(); } catch (Exception ignored) { }
                return false;
            } finally {
                if (out != null) try { out.close(); } catch (Exception ignored) { }
            }
        }

        @JavascriptInterface
        public void exitApp() {
            runOnUiThread(new Runnable() {
                public void run() { finish(); }
            });
        }

        // API Key 只写入 App 私有存储，并用 Android Keystore 中的 AES-GCM 密钥加密。
        @JavascriptInterface
        public boolean saveApiKey(String value) {
            return storeVaultValue(VAULT_API_ENTRY, value);
        }

        @JavascriptInterface
        public String loadApiKey() {
            return readVaultValue(VAULT_API_ENTRY);
        }

        @JavascriptInterface
        public boolean clearApiKey() {
            return clearVaultValue(VAULT_API_ENTRY);
        }

        // 语言模型 API Key：独立条目，与绘图 API Key / 电脑配对信息互不影响。
        @JavascriptInterface
        public boolean saveLlmApiKey(String value) {
            return storeVaultValue(VAULT_LLM_ENTRY, value);
        }

        @JavascriptInterface
        public String loadLlmApiKey() {
            return readVaultValue(VAULT_LLM_ENTRY);
        }

        @JavascriptInterface
        public boolean clearLlmApiKey() {
            return clearVaultValue(VAULT_LLM_ENTRY);
        }

        // One paired computer credential for both workflows and device controls.
        @JavascriptInterface
        public boolean saveStudioRemoteToken(String value) {
            return storeVaultValue(VAULT_STUDIO_ENTRY, value);
        }

        @JavascriptInterface
        public String loadStudioRemoteToken() {
            return readVaultValue(VAULT_STUDIO_ENTRY);
        }

        @JavascriptInterface
        public boolean clearStudioRemoteToken() {
            return clearVaultValue(VAULT_STUDIO_ENTRY);
        }

        @JavascriptInterface
        public void saveImage(final String url, final String filename, final int seed,
                              final int w, final int h) {
            runOnUiThread(new Runnable() {
                public void run() {
                    requestStorageThen(new Runnable() {
                        public void run() { doSaveAsync(url, filename, seed, w, h); }
                    });
                }
            });
        }

        @JavascriptInterface
        public boolean cacheImage(String url, String filename) {
            try { return cacheImageFile(url, filename); }
            catch (Exception e) { return false; }
        }

        @JavascriptInterface
        public boolean cacheArtistLabImage(String dataUrl, String filename) {
            if (dataUrl == null || filename == null || filename.length() == 0 || filename.length() > 180) return false;
            File tmp = null;
            try {
                int comma = dataUrl.indexOf(',');
                if (comma < 0 || comma > 160 || !dataUrl.substring(0, comma).matches("data:image/[a-zA-Z0-9.+-]+;base64")) return false;
                String encoded = dataUrl.substring(comma + 1);
                if (encoded.length() > 48000000) return false;
                byte[] bytes = Base64.decode(encoded, Base64.DEFAULT);
                if (bytes.length < 16 || guessImageMime(bytes) == null) return false;
                File dest = artistLabCacheFile(filename);
                tmp = new File(dest.getParentFile(), dest.getName() + ".tmp");
                FileOutputStream out = new FileOutputStream(tmp, false);
                try {
                    out.write(bytes);
                    out.flush();
                    out.getFD().sync();
                } finally { out.close(); }
                Os.rename(tmp.getAbsolutePath(), dest.getAbsolutePath());
                return true;
            } catch (Exception e) {
                if (tmp != null) tmp.delete();
                android.util.Log.w("ComfyDraw", "缓存画师试验台历史图片失败", e);
                return false;
            }
        }

        @JavascriptInterface
        public String getArtistLabImageUrl(String filename) {
            try {
                File file = artistLabCacheFile(filename);
                return file.isFile() && file.length() > 15 ? Uri.fromFile(file).toString() : "";
            } catch (Exception ignored) { return ""; }
        }

        @JavascriptInterface
        public boolean removeArtistLabImage(String filename) {
            try {
                File file = artistLabCacheFile(filename);
                return !file.exists() || file.delete();
            } catch (Exception ignored) { return false; }
        }

        @JavascriptInterface
        public String getCachedImageUrl(String filename) {
            try {
                File f = cacheFileFor(filename);
                return f.isFile() && f.length() > 15 ? Uri.fromFile(f).toString() : "";
            } catch (Exception e) { return ""; }
        }

        @JavascriptInterface
        public long getCachedImagesBytes() {
            try {
                File[] files = historyCacheDir().listFiles();
                if (files == null) return 0L;
                long total = 0L;
                for (File f : files) {
                    if (f.isFile() && f.getName().endsWith(".img")) total += f.length();
                }
                return total;
            } catch (Exception e) { return 0L; }
        }

        @JavascriptInterface
        public boolean hasCachedImage(String filename) {
            try {
                File f = cacheFileFor(filename);
                return f.isFile() && f.length() > 15;
            } catch (Exception e) { return false; }
        }

        @JavascriptInterface
        public void clearCachedImages() {
            File dir = historyCacheDir();
            File[] files = dir.listFiles();
            if (files == null) return;
            for (File f : files) {
                try { f.delete(); } catch (Exception ignored) { }
            }
        }

        // v6.8：聊天图片独立于 history_cache，避免生成历史清理时误删聊天附件。
        @JavascriptInterface
        public boolean cacheChatImage(String dataUrl, String id) {
            if (dataUrl == null || id == null || id.length() == 0 || id.length() > 160) return false;
            try {
                int comma = dataUrl.indexOf(',');
                if (comma < 0 || !dataUrl.substring(0, Math.min(comma, 80)).matches("data:image/[a-zA-Z0-9.+-]+;base64")) return false;
                if (comma > 20000000) return false;
                String b64 = dataUrl.substring(comma + 1);
                if (b64.length() > 18000000) return false;
                byte[] bytes = Base64.decode(b64, Base64.NO_WRAP);
                if (bytes == null || bytes.length < 16 || bytes.length > 14 * 1024 * 1024) return false;
                File dir = chatCacheDir();
                File tmp = new File(dir, chatKey(id) + ".tmp");
                File dest = new File(dir, chatKey(id) + ".img");
                FileOutputStream out = new FileOutputStream(tmp);
                try { out.write(bytes); out.flush(); } finally { out.close(); }
                if (dest.exists()) dest.delete();
                if (!tmp.renameTo(dest)) { tmp.delete(); return false; }
                return true;
            } catch (Exception ignored) { return false; }
        }

        @JavascriptInterface
        public String getCachedChatImageUrl(String id) {
            return Uri.fromFile(chatCacheFile(id)).toString();
        }

        @JavascriptInterface
        public String loadChatImageData(String id) {
            try {
                File file = chatCacheFile(id);
                if (!file.exists() || file.length() < 16 || file.length() > 14 * 1024 * 1024) return "";
                byte[] bytes = readSmallFile(file, 14 * 1024 * 1024);
                String mime = guessImageMime(bytes);
                if (mime == null) return "";
                return "data:" + mime + ";base64," + Base64.encodeToString(bytes, Base64.NO_WRAP);
            } catch (Exception ignored) { return ""; }
        }

        @JavascriptInterface
        public void pruneChatImages(String idsJson) {
            try {
                JSONArray arr = new JSONArray((idsJson == null || idsJson.length() == 0) ? "[]" : idsJson);
                java.util.HashSet<String> keep = new java.util.HashSet<String>();
                for (int i = 0; i < arr.length(); i++) keep.add(chatKey(arr.optString(i, "")));
                File[] files = chatCacheDir().listFiles();
                if (files == null) return;
                for (File f : files) {
                    String n = f.getName(); int dot = n.lastIndexOf('.');
                    String key = dot > 0 ? n.substring(0, dot) : n;
                    if (!keep.contains(key)) { try { f.delete(); } catch (Exception ignored) { } }
                }
            } catch (Exception ignored) { }
        }

    }

    private File historyCacheDir() {
        File dir = new File(getFilesDir(), "history_cache");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private File generationHistoryFile() {
        return new File(getFilesDir(), "generation_history.json");
    }

    private File chatCacheDir() {
        File dir = new File(getFilesDir(), "chat_cache");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private File artistLabCacheDir() {
        File dir = new File(getFilesDir(), "artist_lab_cache");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private File artistLabCacheFile(String filename) throws Exception {
        if (filename == null || filename.length() == 0 || filename.length() > 180) {
            throw new Exception("无效的试验台历史图片名称");
        }
        return new File(artistLabCacheDir(), cacheKey(filename) + ".img");
    }

    private String chatKey(String id) throws Exception { return cacheKey("chat:" + (id == null ? "" : id)); }

    private File chatCacheFile(String id) {
        try { return new File(chatCacheDir(), chatKey(id) + ".img"); }
        catch (Exception ignored) { return new File(chatCacheDir(), "invalid.img"); }
    }

    private byte[] readSmallFile(File file, int maxBytes) throws Exception {
        if (file == null || !file.exists() || file.length() < 1 || file.length() > maxBytes) return new byte[0];
        FileInputStream in = new FileInputStream(file);
        try {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream((int) file.length());
            byte[] buf = new byte[8192]; int total = 0, n;
            while ((n = in.read(buf)) > 0) {
                total += n; if (total > maxBytes) return new byte[0];
                out.write(buf, 0, n);
            }
            return out.toByteArray();
        } finally { in.close(); }
    }

    private String guessImageMime(byte[] bytes) {
        if (bytes.length >= 3 && (bytes[0] & 0xff) == 0xff && (bytes[1] & 0xff) == 0xd8 && (bytes[2] & 0xff) == 0xff) return "image/jpeg";
        if (bytes.length >= 8 && (bytes[0] & 0xff) == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4e && bytes[3] == 0x47) return "image/png";
        if (bytes.length >= 6 && bytes[0] == 'G' && bytes[1] == 'I' && bytes[2] == 'F') return "image/gif";
        if (bytes.length >= 12 && bytes[0] == 'R' && bytes[1] == 'I' && bytes[2] == 'F' && bytes[3] == 'F' && bytes[8] == 'W' && bytes[9] == 'E' && bytes[10] == 'B' && bytes[11] == 'P') return "image/webp";
        return null;
    }

    private String cacheKey(String filename) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] digest = md.digest((filename == null ? "" : filename).getBytes("UTF-8"));
        StringBuilder sb = new StringBuilder();
        for (byte b : digest) sb.append(String.format("%02x", b & 0xff));
        return sb.toString();
    }

    private File cacheFileFor(String filename) throws Exception {
        return new File(historyCacheDir(), cacheKey(filename) + ".img");
    }

    private synchronized boolean cacheImageFile(String urlStr, String filename) throws Exception {
        File dest = cacheFileFor(filename);
        if (dest.isFile() && dest.length() > 15) return true;
        boolean isData = urlStr != null && urlStr.startsWith("data:image/");
        if (urlStr == null || !(isData || urlStr.startsWith("http://") || urlStr.startsWith("https://"))) return false;

        File tmp = new File(historyCacheDir(), cacheKey(filename) + ".tmp");
        HttpURLConnection conn = null;
        InputStream in = null;
        OutputStream out = null;
        try {
            if (isData) {
                // 在线 API 通常返回 data:image/...;base64,...，直接解码后存入历史缓存。
                int comma = urlStr.indexOf(',');
                if (comma < 0 || !urlStr.substring(0, comma).toLowerCase().contains(";base64")) return false;
                byte[] decoded = Base64.decode(urlStr.substring(comma + 1), Base64.DEFAULT);
                if (decoded == null || decoded.length < 16 || guessImageMime(decoded) == null) return false;
                out = new FileOutputStream(tmp);
                out.write(decoded);
                out.flush();
                out.close();
                out = null;
                Os.rename(tmp.getAbsolutePath(), dest.getAbsolutePath());
                return true;
            }

            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(60000);
            conn.setDoInput(true);
            conn.connect();
            if (conn.getResponseCode() != 200) return false;
            in = conn.getInputStream();
            out = new FileOutputStream(tmp);
            byte[] buf = new byte[8192];
            int n;
            long total = 0;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                total += n;
            }
            out.flush();
            out.close();
            out = null;
            if (total < 16) return false;
            android.graphics.BitmapFactory.Options bounds = new android.graphics.BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            android.graphics.BitmapFactory.decodeFile(tmp.getAbsolutePath(), bounds);
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return false;
            Os.rename(tmp.getAbsolutePath(), dest.getAbsolutePath());
            return true;
        } finally {
            try { if (out != null) out.close(); } catch (Exception ignored) { }
            try { if (in != null) in.close(); } catch (Exception ignored) { }
            try { if (conn != null) conn.disconnect(); } catch (Exception ignored) { }
            try { if (tmp.exists()) tmp.delete(); } catch (Exception ignored) { }
        }
    }

    private SecretKey getOrCreateVaultKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance(ANDROID_KEYSTORE);
        keyStore.load(null);
        if (keyStore.containsAlias(VAULT_KEY_ALIAS)) {
            KeyStore.Entry entry = keyStore.getEntry(VAULT_KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE);
        generator.init(new KeyGenParameterSpec.Builder(
                VAULT_KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return generator.generateKey();
    }

    private synchronized boolean storeVaultValue(String entry, String value) {
        try {
            if (entry == null || entry.length() == 0) return false;
            if (value == null || value.length() == 0) return clearVaultValue(entry);
            if (value.length() > 8192) return false;
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, getOrCreateVaultKey());
            byte[] encrypted = cipher.doFinal(value.getBytes("UTF-8"));
            String packed = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP)
                    + "." + Base64.encodeToString(encrypted, Base64.NO_WRAP);
            return getSharedPreferences(VAULT_PREFS, MODE_PRIVATE)
                    .edit().putString(entry, packed).commit();
        } catch (Exception e) {
            return false;
        }
    }

    private synchronized boolean clearVaultValue(String entry) {
        try {
            if (entry == null || entry.length() == 0) return false;
            return getSharedPreferences(VAULT_PREFS, MODE_PRIVATE)
                    .edit().remove(entry).commit();
        } catch (Exception e) {
            return false;
        }
    }

    private synchronized String readVaultValue(String entry) {
        try {
            if (entry == null || entry.length() == 0) return "";
            String packed = getSharedPreferences(VAULT_PREFS, MODE_PRIVATE)
                    .getString(entry, "");
            int dot = packed.indexOf('.');
            if (dot <= 0 || dot >= packed.length() - 1) return "";
            byte[] iv = Base64.decode(packed.substring(0, dot), Base64.DEFAULT);
            byte[] encrypted = Base64.decode(packed.substring(dot + 1), Base64.DEFAULT);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateVaultKey(), new GCMParameterSpec(128, iv));
            return new String(cipher.doFinal(encrypted), "UTF-8");
        } catch (Exception e) {
            return "";
        }
    }

    private void doSaveAsync(final String url, final String filename,
                             final int seed, final int w, final int h) {
        new Thread(new Runnable() {
            public void run() {
                boolean ok = false;
                String err = "";
                try {
                    ok = doSave(url, filename, seed, w, h);
                } catch (Exception e) {
                    err = e.getMessage() == null ? e.toString() : e.getMessage();
                }

                final boolean fOk = ok;
                final String fErr = err.replace("'", " ").replace("\n", " ")
                                       .replace("\r", " ");

                runOnUiThread(new Runnable() {
                    public void run() {
                        Toast.makeText(MainActivity.this,
                            fOk ? "已保存到相册" : ("保存失败: " + fErr),
                            fOk ? Toast.LENGTH_SHORT : Toast.LENGTH_LONG).show();
                        try {
                            String js = "if(window.onSaveResult)window.onSaveResult("
                                    + (fOk ? "true" : "false") + "," + org.json.JSONObject.quote(fErr)
                                    + "," + org.json.JSONObject.quote(filename) + ");";
                            webView.evaluateJavascript(js, null);
                        } catch (Exception ignored) { }
                    }
                });
            }
        }).start();
    }

    private boolean doSave(String urlStr, String filename, int seed, int w, int h) throws Exception {
        HttpURLConnection conn = null;
        InputStream in = null;
        OutputStream out = null;
        Uri uri = null;

        try {
            if (urlStr != null && urlStr.startsWith("data:image/")) {
                // API image results are data URLs. java.net.URL cannot open the
                // data: scheme, so decode it directly before writing MediaStore.
                int comma = urlStr.indexOf(',');
                if (comma <= 5 || !urlStr.substring(0, comma).toLowerCase().contains(";base64")) {
                    throw new Exception("图片数据格式无效");
                }
                byte[] decoded = Base64.decode(urlStr.substring(comma + 1), Base64.DEFAULT);
                in = new ByteArrayInputStream(decoded);
            } else if (urlStr != null && urlStr.startsWith("file:")) {
                Uri local = Uri.parse(urlStr);
                in = new FileInputStream(new File(local.getPath()));
            } else {
                URL url = new URL(urlStr);
                conn = (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(60000);
                conn.setDoInput(true);
                conn.connect();

                int code = conn.getResponseCode();
                if (code != 200) throw new Exception("HTTP " + code);
                in = conn.getInputStream();
            }

            // 历史图使用 .img 文件名，部分渠道也会把 JPEG 标成 PNG。
            // 按文件头识别格式，保留完整原图和其中的绘图参数。
            in = new BufferedInputStream(in);
            in.mark(16);
            byte[] header = new byte[16];
            int count = 0;
            while (count < header.length) {
                int read = in.read(header, count, header.length - count);
                if (read < 0) throw new Exception("图片数据不完整");
                count += read;
            }
            in.reset();
            String outputMime = guessImageMime(header);
            if (outputMime == null) throw new Exception("无法识别图片格式");
            String ext = outputMime.equals("image/jpeg") ? ".jpg" :
                    outputMime.equals("image/webp") ? ".webp" : outputMime.equals("image/gif") ? ".gif" : ".png";
            if (filename == null || filename.isEmpty()) filename = "ComfyDraw_" + System.currentTimeMillis();
            filename = filename.replaceFirst("(?i)\\.(png|jpe?g|webp|gif|img)$", "") + ext;
            ContentValues values = new ContentValues();
            values.put(MediaStore.Images.Media.DISPLAY_NAME, filename);
            values.put(MediaStore.Images.Media.MIME_TYPE, outputMime);
            if (Build.VERSION.SDK_INT >= 29) {
                values.put(MediaStore.Images.Media.RELATIVE_PATH,
                        Environment.DIRECTORY_PICTURES + "/ComfyDraw");
                values.put(MediaStore.Images.Media.IS_PENDING, 1);
            }

            uri = getContentResolver().insert(
                    MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new Exception("无法创建相册条目");

            out = getContentResolver().openOutputStream(uri);
            if (out == null) throw new Exception("无法写入相册");

            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
            }
            out.flush();
            out.close();
            out = null;

            if (Build.VERSION.SDK_INT >= 29) {
                values.clear();
                values.put(MediaStore.Images.Media.IS_PENDING, 0);
                if (getContentResolver().update(uri, values, null, null) < 1)
                    throw new Exception("相册未能发布图片");
            }

            return true;

        } catch (Exception e) {
            if (uri != null) {
                try { getContentResolver().delete(uri, null, null); } catch (Exception ignored) { }
            }
            throw e;
        } finally {
            try { if (out != null) out.close(); } catch (Exception ignored) { }
            try { if (in != null) in.close(); } catch (Exception ignored) { }
            try { if (conn != null) conn.disconnect(); } catch (Exception ignored) { }
        }
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            if (webView != null && webView.canGoBack()) {
                webView.goBack();
                return true;
            }
            // 退出确认也由站内深色弹层显示，不再调用系统旧式 AlertDialog。
            if (webView != null) {
                webView.evaluateJavascript(
                    "(function(){if(typeof window.onAndroidBack==='function'){window.onAndroidBack();return true;}return false;})()",
                    new ValueCallback<String>() {
                        @Override
                        public void onReceiveValue(String handled) {
                            if (!"true".equals(handled)) finish();
                        }
                    });
            }
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onDestroy() {
        Thread scan = discoveryThread;
        discoveryThread = null;
        if (scan != null) scan.interrupt();
        if (webView != null) {
            webView.loadUrl("about:blank");
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}


