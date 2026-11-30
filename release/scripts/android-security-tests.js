/* Android security & lifecycle checks: extracts and compiles the pure-Java URL validation and
 * stream-cap helpers from Tools.java with javac --release 8 and checks source invariants in
 * PlayerActivity.java and NotificationService.java. */
const assert = require('assert');
const child = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const toolsSrc = fs.readFileSync('apk/app/src/main/java/com/fgl27/twitch/Tools.java', 'utf8');
const playerSrc = fs.readFileSync('apk/app/src/main/java/com/fgl27/twitch/PlayerActivity.java', 'utf8');
const notifySrc = fs.readFileSync('apk/app/src/main/java/com/fgl27/twitch/notification/NotificationService.java', 'utf8');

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

    // Source invariants for PlayerActivity & NotificationService
    let srcChecks = 0;
    const check = (cond, msg) => {
        assert.ok(cond, msg);
        srcChecks++;
    };
    check(!/handler\.proceed\(\)/.test(playerSrc), 'PlayerActivity has no handler.proceed() SSL bypass');
    check(!/WebViewClientOnReceivedSslError/.test(playerSrc), 'PlayerActivity no longer suppresses SSL lint warnings');
    check(/mWebViewKey\.loadUrl\(Constants\.KeyPageUrlBackup\)/.test(playerSrc), 'mWebViewKey CheckURL loads backup into mWebViewKey');
    check(
        /setAllowFileAccessFromFileURLs\(false\)/.test(playerSrc) && /setAllowUniversalAccessFromFileURLs\(false\)/.test(playerSrc),
        'WebView disables file-from-file and universal file access'
    );
    check(/if\s*\(\s*intent\s*==\s*null\s*\)/.test(notifySrc), 'NotificationService guards null START_STICKY intent');
    check(
        !/private\s+void\s+startService\(\)\s*\{\s*super\.onCreate\(\)/.test(notifySrc),
        'NotificationService startService does not call super.onCreate()'
    );
    console.log(srcChecks + ' Java source invariant checks passed');
} finally {
    fs.rmSync(tempDir, {recursive: true, force: true});
}
