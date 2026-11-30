/* Android security & lifecycle checks: extracts and compiles the pure-Java URL validation and
 * stream-cap helpers from Tools.java and compiles DebugLogServer.java against minimal Android
 * stubs with javac --release 8, plus checks source invariants in PlayerActivity.java,
 * NotificationService.java, and DebugLogServer.java. */
const assert = require('assert');
const child = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const toolsSrc = fs.readFileSync('apk/app/src/main/java/com/fgl27/twitch/Tools.java', 'utf8');
const playerSrc = fs.readFileSync('apk/app/src/main/java/com/fgl27/twitch/PlayerActivity.java', 'utf8');
const notifySrc = fs.readFileSync('apk/app/src/main/java/com/fgl27/twitch/notification/NotificationService.java', 'utf8');
const debugLogSrc = fs.readFileSync('apk/app/src/main/java/com/fgl27/twitch/DebugLogServer.java', 'utf8');

function extractSlice(src, startMarker, endMarker) {
    const start = src.indexOf(startMarker);
    const end = src.indexOf(endMarker, start);
    if (start === -1 || end === -1) throw new Error('Could not extract ' + startMarker);
    return src.slice(start, end);
}

const helpersSlice = extractSlice(toolsSrc, '    static final int MAX_READ_FULLY_BYTES', '    static void closeQuietly(');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sptv-sec-'));
try {
    const javaFile = path.join(tempDir, 'ToolsSecurityHarness.java');
    const source = [
        'import java.io.ByteArrayInputStream;',
        'import java.io.ByteArrayOutputStream;',
        'import java.io.Closeable;',
        'import java.io.IOException;',
        'import java.io.InputStream;',
        'import java.net.URI;',
        'import java.nio.charset.StandardCharsets;',
        'import java.util.Arrays;',
        'import java.util.Locale;',
        '',
        '@interface Nullable {}',
        '',
        'public class ToolsSecurityHarness {',
        helpersSlice,
        '    static void closeQuietly(@Nullable Closeable c) {',
        '        if (c != null) { try { c.close(); } catch (Exception ignored) {} }',
        '    }',
        '    static void check(boolean cond, String msg) {',
        '        if (!cond) throw new AssertionError(msg);',
        '        checks++;',
        '    }',
        '    static int checks = 0;',
        '    public static void main(String[] args) throws Throwable {',
        '        // APK download allowlist',
        '        check(isAllowedApkDownloadUrl("https://github.com/YofarDev/SmarterPurpleTV/releases/download/405/app.apk"), "github.com allowed");',
        '        check(isAllowedApkDownloadUrl("https://objects.githubusercontent.com/github-production-release-asset/1.apk"), "objects.githubusercontent.com allowed");',
        '        check(isAllowedApkDownloadUrl("https://release-assets.githubusercontent.com/file.apk"), "release-assets.githubusercontent.com allowed");',
        '        check(!isAllowedApkDownloadUrl("http://github.com/YofarDev/SmarterPurpleTV/releases/download/405/app.apk"), "http:// rejected");',
        '        check(!isAllowedApkDownloadUrl("https://evil.com/github.com/app.apk"), "untrusted host rejected");',
        '        check(!isAllowedApkDownloadUrl("https://user@github.com/app.apk"), "userinfo rejected");',
        '        check(!isAllowedApkDownloadUrl("file:///sdcard/app.apk"), "file:// rejected");',
        '        check(!isAllowedApkDownloadUrl(null) && !isAllowedApkDownloadUrl(""), "null/empty rejected");',
        '',
        '        // WebView URL allowlist',
        '        check(isAllowedWebViewUrl("https://yofardev.github.io/SmarterPurpleTV/release/index.html", false, true), "release page allowed");',
        '        check(isAllowedWebViewUrl("https://smarttv-client-for-twitch.web.app/index.html", false, false), "backup page allowed");',
        '        check(isAllowedWebViewUrl("https://id.twitch.tv/oauth2/authorize?client_id=x", false, true), "twitch oauth allowed on main");',
        '        check(!isAllowedWebViewUrl("https://id.twitch.tv/oauth2/authorize?client_id=x", false, false), "twitch oauth blocked on key webview");',
        '        check(!isAllowedWebViewUrl("https://evil-twitch.tv/phish", false, true), "lookalike suffix domain rejected");',
        '        check(!isAllowedWebViewUrl("file:///android_asset/app/index.html", false, true), "asset blocked when LoadFromAssets=false");',
        '        check(isAllowedWebViewUrl("file:///android_asset/app/index.html?code=abc", true, true), "asset allowed when LoadFromAssets=true");',
        '        check(!isAllowedWebViewUrl("file:///android_asset/app/../../etc/passwd", true, true), "asset path traversal rejected");',
        '        check(!isAllowedWebViewUrl("file:///sdcard/evil.html", true, true), "arbitrary file:// rejected");',
        '        check(!isAllowedWebViewUrl("javascript:alert(1)", true, true), "javascript: rejected");',
        '        check(isHttpsUrl("https://accounts.example.com/challenge") && !isHttpsUrl("http://accounts.example.com"), "isHttpsUrl enforces https");',
        '',
        '        // readFullyString stream cap',
        '        String ok = readFullyString(new ByteArrayInputStream("hello".getBytes(StandardCharsets.UTF_8)));',
        '        check("hello".equals(ok), "readFullyString reads normal input");',
        '        byte[] over = new byte[MAX_READ_FULLY_BYTES + 1];',
        "        Arrays.fill(over, (byte) 'a');",
        '        boolean threw = false;',
        '        try { readFullyString(new ByteArrayInputStream(over)); } catch (IOException e) { threw = true; }',
        '        check(threw, "readFullyString throws IOException above MAX_READ_FULLY_BYTES");',
        '        System.out.println(checks + " Java security helper checks passed");',
        '    }',
        '}'
    ].join('\n');

    fs.writeFileSync(javaFile, source);
    let res = child.spawnSync('javac', ['--release', '8', '-d', tempDir, javaFile], {encoding: 'utf8'});
    if (res.status !== 0) throw new Error('javac failed: ' + res.stderr);
    res = child.spawnSync('java', ['-cp', tempDir, 'ToolsSecurityHarness'], {encoding: 'utf8'});
    if (res.status !== 0) throw new Error('java failed: ' + res.stderr);
    process.stdout.write(res.stdout);

    // Compile and run DebugLogServer against minimal Android SDK stubs
    const writeStub = (relPath, content) => {
        const full = path.join(tempDir, relPath);
        fs.mkdirSync(path.dirname(full), {recursive: true});
        fs.writeFileSync(full, content);
        return full;
    };
    const stubFiles = [
        writeStub(
            'android/content/Context.java',
            [
                'package android.content;',
                'import java.io.File;',
                'public abstract class Context {',
                '    public static final String NSD_SERVICE = "servicediscovery";',
                '    public Context getApplicationContext() { return this; }',
                '    public File getExternalFilesDir(String type) { return null; }',
                '    public File getFilesDir() { return null; }',
                '    public Object getSystemService(String name) { return null; }',
                '}'
            ].join('\n')
        ),
        writeStub(
            'android/net/nsd/NsdServiceInfo.java',
            [
                'package android.net.nsd;',
                'public class NsdServiceInfo {',
                '    private String name = "";',
                '    public void setServiceType(String type) {}',
                '    public void setServiceName(String name) { this.name = name; }',
                '    public String getServiceName() { return name; }',
                '    public void setPort(int port) {}',
                '}'
            ].join('\n')
        ),
        writeStub(
            'android/net/nsd/NsdManager.java',
            [
                'package android.net.nsd;',
                'public class NsdManager {',
                '    public static final int PROTOCOL_DNS_SD = 1;',
                '    public interface RegistrationListener {',
                '        void onServiceRegistered(NsdServiceInfo serviceInfo);',
                '        void onRegistrationFailed(NsdServiceInfo serviceInfo, int errorCode);',
                '        void onServiceUnregistered(NsdServiceInfo serviceInfo);',
                '        void onUnregistrationFailed(NsdServiceInfo serviceInfo, int errorCode);',
                '    }',
                '    public void registerService(NsdServiceInfo info, int proto, RegistrationListener listener) {}',
                '    public void unregisterService(RegistrationListener listener) {}',
                '}'
            ].join('\n')
        ),
        writeStub(
            'android/os/Build.java',
            [
                'package android.os;',
                'public class Build {',
                '    public static final String MANUFACTURER = "TestMaker";',
                '    public static final String MODEL = "TestTV";',
                '    public static class VERSION { public static final String RELEASE = "14"; }',
                '}'
            ].join('\n')
        ),
        writeStub(
            'android/util/Log.java',
            [
                'package android.util;',
                'public final class Log {',
                '    public static int i(String tag, String msg) { return 0; }',
                '    public static int e(String tag, String msg) { return 0; }',
                '    public static int e(String tag, String msg, Throwable tr) { return 0; }',
                '}'
            ].join('\n')
        ),
        writeStub(
            'com/fgl27/twitch/DebugLogServerHarness.java',
            [
                'package com.fgl27.twitch;',
                'import java.io.*;',
                'import java.net.*;',
                'import java.nio.charset.StandardCharsets;',
                'import java.nio.file.*;',
                'public final class DebugLogServerHarness {',
                '    static int checks = 0;',
                '    static void check(boolean cond, String msg) {',
                '        if (!cond) throw new AssertionError(msg);',
                '        checks++;',
                '    }',
                '    static String request(int port, String method, String path, String host, String headers) throws Exception {',
                '        try (Socket socket = new Socket("127.0.0.1", port)) {',
                '            socket.setSoTimeout(3000);',
                '            socket.getOutputStream().write((method + " " + path + " HTTP/1.1\\r\\nHost: " + host + "\\r\\n" + headers + "\\r\\n").getBytes(StandardCharsets.US_ASCII));',
                '            ByteArrayOutputStream output = new ByteArrayOutputStream();',
                '            byte[] buf = new byte[8192];',
                '            int read;',
                '            while ((read = socket.getInputStream().read(buf)) != -1) output.write(buf, 0, read);',
                '            return new String(output.toByteArray(), StandardCharsets.UTF_8);',
                '        }',
                '    }',
                '    public static void main(String[] args) throws Exception {',
                '        Path logDir = Files.createTempDirectory("sptv-debuglog-test-");',
                '        try {',
                '            Files.write(logDir.resolve("debug.log"), "SECRET_LOG_LINE_123\\n".getBytes(StandardCharsets.UTF_8));',
                '            int port = DebugLogServer.startForTest(logDir.toFile());',
                '            check(DebugLogServer.isRunning(), "DebugLogServer reports running");',
                '            String token = DebugLogServer.getAuthToken();',
                '            check(token.matches("[a-f0-9]{32}"), "32-char hex per-session pairing token generated");',
                '            String host = "127.0.0.1:" + port;',
                '',
                '            // Info page must not leak token or logs and must include hardening headers',
                '            String info = request(port, "GET", "/", host, "");',
                '            check(info.startsWith("HTTP/1.1 200 OK"), "Info page returns 200");',
                '            check(!info.contains(token), "Info page does not leak pairing token");',
                '            check(!info.contains("SECRET_LOG_LINE_123"), "Info page does not expose logs");',
                '            check(info.contains("Cache-Control: no-store"), "Info page sets Cache-Control: no-store");',
                '            check(info.contains("X-Content-Type-Options: nosniff"), "Info page sets nosniff");',
                '            check(info.contains("Content-Security-Policy: frame-ancestors \'none\'"), "Info page sets frame-ancestors none");',
                '',
                '            // Unauthenticated / wrong-token / wrong-origin / wrong-method checks',
                '            String noAuth = request(port, "GET", "/log", host, "");',
                '            check(noAuth.startsWith("HTTP/1.1 401 Unauthorized"), "Unauthenticated /log returns 401");',
                '            check(!noAuth.contains("SECRET_LOG_LINE_123"), "401 response does not leak logs");',
                '            check(request(port, "GET", "/log", host, "Authorization: Bearer wrong\\r\\n").startsWith("HTTP/1.1 401"), "Wrong Bearer token rejected");',
                '            check(request(port, "GET", "/log?token=wrong", host, "").startsWith("HTTP/1.1 401"), "Wrong query token rejected");',
                '            check(request(port, "GET", "/log", host, "Authorization: Bearer " + token + "\\r\\nOrigin: https://evil.example\\r\\n").startsWith("HTTP/1.1 403"), "Foreign Origin rejected");',
                '            check(request(port, "POST", "/log", host, "Authorization: Bearer " + token + "\\r\\n").startsWith("HTTP/1.1 405"), "POST rejected with 405");',
                '            check(request(port, "GET", "/missing", host, "").startsWith("HTTP/1.1 404"), "Unknown path returns 404");',
                '',
                '            // Valid token delivery paths',
                '            String viaBearer = request(port, "GET", "/log", host, "Authorization: Bearer " + token + "\\r\\n");',
                '            check(viaBearer.startsWith("HTTP/1.1 200 OK") && viaBearer.contains("SECRET_LOG_LINE_123"), "Bearer auth serves logs");',
                '            String viaHeader = request(port, "GET", "/log", host, "X-SPTV-Debug-Token: " + token + "\\r\\n");',
                '            check(viaHeader.startsWith("HTTP/1.1 200 OK") && viaHeader.contains("SECRET_LOG_LINE_123"), "X-SPTV-Debug-Token serves logs");',
                '            String viaQuery = request(port, "GET", "/log?token=" + token, host, "");',
                '            check(viaQuery.startsWith("HTTP/1.1 200 OK") && viaQuery.contains("SECRET_LOG_LINE_123"), "Query token serves logs");',
                '',
                '            // Stalled client must not block other clients (worker pool offload)',
                '            try (Socket stalled = new Socket("127.0.0.1", port)) {',
                '                stalled.getOutputStream().write("GET /log HTTP/1.1\\r\\n".getBytes(StandardCharsets.US_ASCII));',
                '                stalled.getOutputStream().flush();',
                '                long t0 = System.currentTimeMillis();',
                '                String concurrent = request(port, "GET", "/log", host, "Authorization: Bearer " + token + "\\r\\n");',
                '                long elapsed = System.currentTimeMillis() - t0;',
                '                check(concurrent.startsWith("HTTP/1.1 200 OK") && concurrent.contains("SECRET_LOG_LINE_123"), "Concurrent request succeeds while another client stalls");',
                '                check(elapsed < 1500, "Concurrent request was not blocked by stalled client (elapsed=" + elapsed + "ms)");',
                '            }',
                '',
                '            // Oversized header line must not kill listener',
                '            try (Socket bad = new Socket("127.0.0.1", port)) {',
                '                byte[] huge = new byte[5000];',
                "                java.util.Arrays.fill(huge, (byte) 'A');",
                '                bad.getOutputStream().write(("GET / HTTP/1.1\\r\\nX-Big: ").getBytes(StandardCharsets.US_ASCII));',
                '                bad.getOutputStream().write(huge);',
                '                bad.getOutputStream().write("\\r\\n\\r\\n".getBytes(StandardCharsets.US_ASCII));',
                '                bad.setSoTimeout(2000);',
                '                try { bad.getInputStream().read(); } catch (IOException ignored) {}',
                '            }',
                '            check(request(port, "GET", "/", host, "").startsWith("HTTP/1.1 200 OK"), "Oversized header request does not kill listener");',
                '',
                '            // Restart rotates pairing token and invalidates prior token',
                '            int port2 = DebugLogServer.startForTest(logDir.toFile());',
                '            String token2 = DebugLogServer.getAuthToken();',
                '            check(!token2.equals(token) && token2.matches("[a-f0-9]{32}"), "Restart rotates pairing token");',
                '            check(request(port2, "GET", "/log", "127.0.0.1:" + port2, "Authorization: Bearer " + token + "\\r\\n").startsWith("HTTP/1.1 401"), "Old token rejected after restart");',
                '            check(request(port2, "GET", "/log", "127.0.0.1:" + port2, "Authorization: Bearer " + token2 + "\\r\\n").startsWith("HTTP/1.1 200 OK"), "New token accepted after restart");',
                '            DebugLogServer.stopForTest();',
                '            check(!DebugLogServer.isRunning(), "stopForTest clears running state");',
                '            System.out.println(checks + " DebugLogServer security & concurrency checks passed");',
                '        } finally {',
                '            DebugLogServer.stopForTest();',
                '            Files.deleteIfExists(logDir.resolve("debug.log"));',
                '            Files.deleteIfExists(logDir);',
                '        }',
                '    }',
                '}'
            ].join('\n')
        )
    ];

    res = child.spawnSync('javac', ['--release', '8', '-d', tempDir, 'apk/app/src/main/java/com/fgl27/twitch/DebugLogServer.java', ...stubFiles], {
        encoding: 'utf8'
    });
    if (res.status !== 0) throw new Error('DebugLogServer javac failed: ' + res.stderr);
    res = child.spawnSync('java', ['-cp', tempDir, 'com.fgl27.twitch.DebugLogServerHarness'], {encoding: 'utf8'});
    if (res.status !== 0) throw new Error('DebugLogServerHarness failed: ' + res.stderr);
    process.stdout.write(res.stdout);

    // Source invariants for PlayerActivity, NotificationService, DebugLogServer, and web bridge/settings
    const osInterfaceSrc = fs.readFileSync('app/specific/OSInterface.js', 'utf8');
    const settingsSrc = fs.readFileSync('app/specific/Settings.js', 'utf8');
    let srcChecks = 0;
    const check = (cond, msg) => {
        assert.ok(cond, msg);
        srcChecks++;
    };
    check(!/handler\.proceed\(\)/.test(playerSrc), 'PlayerActivity has no handler.proceed() SSL bypass');
    check(!/WebViewClientOnReceivedSslError/.test(playerSrc), 'PlayerActivity no longer suppresses SSL lint warnings');
    check(/mWebViewKey\.loadUrl\(Constants\.KeyPageUrlBackup\)/.test(playerSrc), 'mWebViewKey CheckURL loads backup into mWebViewKey');
    check(
        /setAllowFileAccessFromFileURLs\(allowLocalAssets\)/.test(playerSrc) &&
            /setAllowUniversalAccessFromFileURLs\(allowLocalAssets\)/.test(playerSrc) &&
            /setAllowFileAccessFromFileURLs\(allowKeyLocalAssets\)/.test(playerSrc) &&
            /setAllowUniversalAccessFromFileURLs\(allowKeyLocalAssets\)/.test(playerSrc),
        'WebView scopes file-from-file and universal file access to local asset-testing mode'
    );
    check(
        /loadUrlInternal blocked disallowed URL/.test(playerSrc) && /CleanAndLoadUrl blocked disallowed URL/.test(playerSrc),
        'PlayerActivity logs rejected WebView URLs via Tools.recordException'
    );
    check(/GetDebugLogToken\(\)/.test(playerSrc), 'PlayerActivity exposes DebugLogServer token');
    check(/if\s*\(\s*intent\s*==\s*null\s*\)/.test(notifySrc), 'NotificationService guards null START_STICKY intent');
    check(
        !/private\s+void\s+startService\(\)\s*\{\s*super\.onCreate\(\)/.test(notifySrc),
        'NotificationService startService does not call super.onCreate()'
    );
    check(/volatile\s+ServerSocket\s+serverSocket/.test(debugLogSrc), 'DebugLogServer serverSocket is volatile');
    check(
        /ThreadPoolExecutor/.test(debugLogSrc) && /ArrayBlockingQueue/.test(debugLogSrc),
        'DebugLogServer offloads client sockets onto a bounded executor'
    );
    check(
        /MessageDigest\.isEqual/.test(debugLogSrc) && /SecureRandom/.test(debugLogSrc),
        'DebugLogServer uses SecureRandom token and constant-time comparison'
    );
    check(!/Log\.i\([^;]*authToken/.test(debugLogSrc), 'DebugLogServer does not write authToken to logcat');
    check(
        /function OSInterface_GetDebugLogToken\(\)/.test(osInterfaceSrc) &&
            /debug_logs_token/.test(settingsSrc) &&
            /OSInterface_GetDebugLogToken\(\)/.test(settingsSrc),
        'OSInterface and Settings display the DebugLogServer pairing token persistently'
    );
    console.log(srcChecks + ' Java source invariant checks passed');
} finally {
    fs.rmSync(tempDir, {recursive: true, force: true});
}
