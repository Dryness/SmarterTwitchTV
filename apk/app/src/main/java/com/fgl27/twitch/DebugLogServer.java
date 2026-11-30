/*
 * Copyright (c) 2017–present Felipe de Leon <fglfgl27@gmail.com>
 *
 * This file is part of SmartTwitchTV <https://github.com/fgl27/SmartTwitchTV>
 *
 * SmartTwitchTV is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * SmartTwitchTV is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with SmartTwitchTV.  If not, see <https://www.gnu.org/licenses/>.
 *
 */

package com.fgl27.twitch;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.os.Build;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.UnsupportedEncodingException;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/**
 * Local debug log server.
 *
 * Captures the app's own logcat output into rotating files and serves them over http on the
 * local network, so the device logs can be read from a computer on the same network (for
 * example while diagnosing player or ad blocking issues). The service is announced on the
 * network via mDNS as "_sptv._tcp.".
 *
 * Since API 16 an app can only read its own logcat output, so nothing from other apps or the
 * system is captured or exposed.
 *
 * Everything here is best effort: on any failure the server just doesn't run, the app itself
 * is never impacted.
 */
public final class DebugLogServer {

    private static final String TAG = "STTV_DebugLog";

    private static final int PORT = 8977;
    private static final String SERVICE_TYPE = "_sptv._tcp.";
    //Rotate the capture at 2mb keeping 3 old copies (~8mb of history, the app logs whole
    //playlists what makes the capture grow fast), at most ~6mb is served per request
    private static final int ROTATE_KB = 2048;
    private static final int ROTATE_COUNT = 3;
    private static final int MAX_SERVED_BYTES = 6 * 1024 * 1024;
    private static final int CLIENT_TIMEOUT_MS = 5000;
    private static final int WORKER_THREADS = 2;
    private static final int WORKER_QUEUE_CAPACITY = 8;

    private static volatile Context appContext;
    private static volatile File overrideLogDir;
    private static Process logcatProcess;
    private static volatile ServerSocket serverSocket;
    private static volatile String authToken;
    private static Thread acceptThread;
    private static ThreadPoolExecutor workers;
    private static final Set<Socket> activeClients = Collections.newSetFromMap(new ConcurrentHashMap<>());
    private static NsdManager nsdManager;
    private static NsdManager.RegistrationListener nsdListener;

    private DebugLogServer() {}

    public static synchronized void setEnabled(Context context, boolean enable) {
        if (enable) start(context);
        else stop();
    }

    public static boolean isRunning() {
        ServerSocket listener = serverSocket;
        return listener != null && !listener.isClosed();
    }

    public static String getAuthToken() {
        String token = authToken;
        return token != null ? token : "";
    }

    static synchronized int startForTest(File directory) throws IOException {
        stop();
        overrideLogDir = directory;
        ServerSocket listener = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
        startListener(listener);
        return listener.getLocalPort();
    }

    static synchronized void stopForTest() {
        stop();
    }

    private static void start(Context context) {
        if (serverSocket != null) return; //already running
        if (context == null) return;

        appContext = context.getApplicationContext();
        overrideLogDir = null;

        try {
            File dir = logDir();
            if (dir == null) return;

            // "-v time" prefixes each line with its date, the rotation keeps the recent
            // history bounded without any manual cleanup
            logcatProcess = new ProcessBuilder(
                "logcat",
                "-v",
                "time",
                "-f",
                new File(dir, "debug.log").getAbsolutePath(),
                "-r",
                String.valueOf(ROTATE_KB),
                "-n",
                String.valueOf(ROTATE_COUNT)
            ).start();

            ServerSocket listener = new ServerSocket(PORT);
            startListener(listener);

            registerService(appContext);

            Log.i(TAG, "debug log server started, http port " + PORT + " ips " + getIpAddresses() + " token " + authToken);
        } catch (Exception e) {
            Log.e(TAG, "failed to start the debug log server", e);
            stop();
        }
    }

    private static void startListener(ServerSocket listener) {
        authToken = generateToken();
        serverSocket = listener;

        ThreadPoolExecutor executor = new ThreadPoolExecutor(
            WORKER_THREADS,
            WORKER_THREADS,
            30,
            TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(WORKER_QUEUE_CAPACITY),
            runnable -> {
                Thread thread = new Thread(runnable, "SPTV-debuglog-worker");
                thread.setDaemon(true);
                return thread;
            }
        );
        executor.allowCoreThreadTimeOut(true);
        workers = executor;

        acceptThread = new Thread(() -> acceptLoop(listener, executor), "SPTV-debuglog-accept");
        acceptThread.setDaemon(true);
        acceptThread.start();
    }

    private static synchronized void stop() {
        if (nsdManager != null && nsdListener != null) {
            try {
                nsdManager.unregisterService(nsdListener);
            } catch (IllegalArgumentException e) {
                //was not registered
            }
            nsdManager = null;
            nsdListener = null;
        }

        ServerSocket listener = serverSocket;
        serverSocket = null;
        authToken = null;
        overrideLogDir = null;

        if (listener != null) {
            try {
                listener.close();
            } catch (IOException ignored) {}
        }

        for (Socket client : activeClients) {
            try {
                client.close();
            } catch (IOException ignored) {}
        }
        activeClients.clear();

        if (workers != null) {
            workers.shutdownNow();
            workers = null;
        }

        acceptThread = null;

        if (logcatProcess != null) {
            logcatProcess.destroy();
            logcatProcess = null;
        }
    }

    private static File logDir() {
        File testDir = overrideLogDir;
        if (testDir != null) return testDir;
        Context ctx = appContext;
        if (ctx == null) return null;
        File dir = ctx.getExternalFilesDir(null);
        return dir != null ? dir : ctx.getFilesDir();
    }

    private static void acceptLoop(ServerSocket listener, ThreadPoolExecutor executor) {
        int consecutiveFailures = 0;

        while (serverSocket == listener && !listener.isClosed()) {
            try {
                Socket socket = listener.accept();
                consecutiveFailures = 0;
                activeClients.add(socket);
                try {
                    executor.execute(() -> {
                        try (Socket client = socket) {
                            client.setSoTimeout(CLIENT_TIMEOUT_MS);
                            handleClient(client);
                        } catch (Exception ignored) {
                            //One bad client (a stall past the read timeout, an early close) must not
                            //affect other connections or end the accept loop.
                        } finally {
                            activeClients.remove(socket);
                        }
                    });
                } catch (RuntimeException rejected) {
                    try {
                        socket.close();
                    } catch (IOException ignored) {}
                    activeClients.remove(socket);
                }
            } catch (IOException e) {
                //A real stop() closes/nulls serverSocket; end the loop only then.
                if (serverSocket != listener || listener.isClosed()) return;
                consecutiveFailures++;
                if (consecutiveFailures >= 10) {
                    try {
                        Thread.sleep(1000);
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        return;
                    }
                }
            }
        }
    }

    private static String readLine(InputStream input) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        int value;
        while ((value = input.read()) != -1) {
            if (value == '\n') return new String(bytes.toByteArray(), StandardCharsets.US_ASCII).trim();
            if (bytes.size() >= 4096) throw new IOException("Header too large");
            bytes.write(value);
        }
        throw new IOException("Incomplete request");
    }

    private static void handleClient(Socket socket) throws IOException {
        InputStream input = socket.getInputStream();
        String[] request = readLine(input).split(" ");
        if (request.length != 3) {
            respond(socket, 400, "text/plain; charset=utf-8", "Bad request");
            return;
        }

        Map<String, String> headers = new HashMap<>();
        int total = 0;
        for (int i = 0; i < 32; i++) {
            String line = readLine(input);
            if (line.isEmpty()) break;
            total += line.length();
            if (total > 8192 || i == 31) throw new IOException("Too many headers");
            int colon = line.indexOf(':');
            if (colon <= 0) throw new IOException("Malformed header");
            headers.put(line.substring(0, colon).toLowerCase(Locale.US), line.substring(colon + 1).trim());
        }

        if (!"GET".equals(request[0])) {
            respond(socket, 405, "text/plain; charset=utf-8", "GET required");
            return;
        }

        String origin = headers.get("origin");
        if (origin != null) {
            String host = headers.get("host");
            if (host == null || host.isEmpty() || !origin.equalsIgnoreCase("http://" + host)) {
                respond(socket, 403, "text/plain; charset=utf-8", "Forbidden");
                return;
            }
        }

        String target = request[1];
        int queryIdx = target.indexOf('?');
        String path = queryIdx >= 0 ? target.substring(0, queryIdx) : target;
        String query = queryIdx >= 0 ? target.substring(queryIdx + 1) : "";

        if ("/".equals(path) || "/index.html".equals(path)) {
            respond(socket, 200, "text/html; charset=utf-8", infoPage());
            return;
        }

        if ("/log".equals(path)) {
            String expected = authToken;
            String supplied = extractToken(headers, query);
            if (expected == null || expected.isEmpty() || !constantTimeEquals(expected, supplied)) {
                respond(
                    socket,
                    401,
                    "text/plain; charset=utf-8",
                    "Unauthorized: provide the per-session pairing token via Authorization: Bearer <token>, X-SPTV-Debug-Token, or ?token=<token>."
                );
                return;
            }
            respond(socket, 200, "text/plain; charset=utf-8", collectLogs());
            return;
        }

        respond(socket, 404, "text/plain; charset=utf-8", "Not found");
    }

    private static void respond(Socket socket, int status, String type, String body) throws IOException {
        respond(socket, status, type, body.getBytes(StandardCharsets.UTF_8));
    }

    private static void respond(Socket socket, int status, String type, byte[] body) throws IOException {
        String reason;
        switch (status) {
            case 200:
                reason = "OK";
                break;
            case 400:
                reason = "Bad Request";
                break;
            case 401:
                reason = "Unauthorized";
                break;
            case 403:
                reason = "Forbidden";
                break;
            case 404:
                reason = "Not Found";
                break;
            case 405:
                reason = "Method Not Allowed";
                break;
            default:
                reason = "Error";
                break;
        }
        String extra = status == 401 ? "WWW-Authenticate: Bearer realm=\"SPTV Debug Logs\"\r\n" : "";
        OutputStream output = socket.getOutputStream();
        output.write(
            ("HTTP/1.1 "
                + status
                + " "
                + reason
                + "\r\nContent-Type: "
                + type
                + "\r\nContent-Length: "
                + body.length
                + "\r\n"
                + extra
                + "Cache-Control: no-store"
                + "\r\nX-Content-Type-Options: nosniff"
                + "\r\nReferrer-Policy: no-referrer"
                + "\r\nContent-Security-Policy: frame-ancestors 'none'"
                + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII)
        );
        output.write(body);
        output.flush();
    }

    private static String generateToken() {
        byte[] random = new byte[16];
        new SecureRandom().nextBytes(random);
        StringBuilder token = new StringBuilder(random.length * 2);
        for (byte value : random) {
            token.append(String.format(Locale.US, "%02x", value & 255));
        }
        return token.toString();
    }

    private static String extractToken(Map<String, String> headers, String query) {
        String auth = headers.get("authorization");
        if (auth != null && auth.length() > 7 && auth.substring(0, 7).equalsIgnoreCase("Bearer ")) {
            return auth.substring(7).trim();
        }
        String headerToken = headers.get("x-sptv-debug-token");
        if (headerToken != null && !headerToken.isEmpty()) return headerToken;
        String pairingToken = headers.get("x-sptv-pairing");
        if (pairingToken != null && !pairingToken.isEmpty()) return pairingToken;
        if (query != null && !query.isEmpty()) {
            for (String param : query.split("&")) {
                if (param.startsWith("token=")) {
                    try {
                        return URLDecoder.decode(param.substring(6), "UTF-8").trim();
                    } catch (IllegalArgumentException | UnsupportedEncodingException ignored) {
                        return "";
                    }
                }
            }
        }
        return "";
    }

    private static boolean constantTimeEquals(String expected, String supplied) {
        if (expected == null || supplied == null || supplied.isEmpty()) return false;
        return MessageDigest.isEqual(expected.getBytes(StandardCharsets.UTF_8), supplied.getBytes(StandardCharsets.UTF_8));
    }

    private static String escapeHtml(String value) {
        if (value == null) return "";
        return value
            .replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
            .replace("\"", "&quot;")
            .replace("'", "&#39;");
    }

    /**
     * Rotated copies followed by the current capture (oldest to newest), capped to
     * the most recent MAX_SERVED_BYTES. Tail truncation must never discard current logs.
     */
    private static byte[] collectLogs() {
        return collectLogFiles(logDir());
    }

    static byte[] collectLogFiles(File directory) {
        if (directory == null) return new byte[0];
        ByteArrayOutputStream output = new ByteArrayOutputStream(64 * 1024);

        try {
            for (int i = ROTATE_COUNT; i >= 1; i--) {
                appendFile(output, new File(directory, "debug.log." + i), "\n===== rotated part " + i + " (older) =====\n");
            }
            appendFile(output, new File(directory, "debug.log"), "\n===== current capture =====\n");
        } catch (Exception e) {
            write(output, "error collecting logs: " + e + "\n");
        }

        byte[] full = output.toByteArray();

        if (full.length <= MAX_SERVED_BYTES) return full;

        byte[] tail = new byte[MAX_SERVED_BYTES];
        System.arraycopy(full, full.length - MAX_SERVED_BYTES, tail, 0, MAX_SERVED_BYTES);

        ByteArrayOutputStream result = new ByteArrayOutputStream(MAX_SERVED_BYTES + 128);
        write(result, "\n... log truncated, showing the most recent part ...\n");
        result.write(tail, 0, tail.length);

        return result.toByteArray();
    }

    private static void appendFile(ByteArrayOutputStream output, File file, String header) {
        if (header != null) write(output, header);

        if (file == null || !file.exists() || file.length() == 0) return;

        try (FileInputStream input = new FileInputStream(file)) {
            byte[] buffer = new byte[8192];
            int read;

            while ((read = input.read(buffer)) != -1) {
                output.write(buffer, 0, read);
                if (output.size() > MAX_SERVED_BYTES * 2) break; //hard cap while reading
            }
        } catch (IOException e) {
            write(output, "error reading " + file + ": " + e + "\n");
        }
    }

    private static void write(ByteArrayOutputStream output, String text) {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        output.write(bytes, 0, bytes.length);
    }

    private static String infoPage() {
        return "<!DOCTYPE html><html><head><meta charset='utf-8'><title>SPTV debug logs</title></head><body>"
            + "<h3>Smarter Purple TV debug logs</h3>"
            + "<form method='get' action='/log'>"
            + "<label for='token'>Pairing token: </label>"
            + "<input id='token' name='token' type='password' autocomplete='off' required> "
            + "<button type='submit'>Download the logs</button>"
            + "</form>"
            + "<p>Plain text, most recent "
            + (ROTATE_KB * (ROTATE_COUNT + 1))
            + "kb max. You can also send <code>Authorization: Bearer &lt;token&gt;</code> or <code>X-SPTV-Debug-Token: &lt;token&gt;</code>.</p>"
            + "<p>Device: "
            + escapeHtml(Build.MANUFACTURER)
            + " "
            + escapeHtml(Build.MODEL)
            + ", android "
            + escapeHtml(Build.VERSION.RELEASE)
            + "</p>"
            + "<p>This server only exposes this app's own logs and only on the local network. It can be disabled in the app settings.</p>"
            + "</body></html>";
    }

    private static void registerService(Context context) {
        try {
            nsdManager = (NsdManager) context.getSystemService(Context.NSD_SERVICE);
            if (nsdManager == null) return;

            NsdServiceInfo serviceInfo = new NsdServiceInfo();
            serviceInfo.setServiceType(SERVICE_TYPE);
            serviceInfo.setServiceName("SPTV-" + Build.MODEL.replaceAll("[^A-Za-z0-9]", ""));
            serviceInfo.setPort(PORT);

            nsdListener = new NsdManager.RegistrationListener() {
                @Override
                public void onServiceRegistered(NsdServiceInfo serviceInfo) {
                    Log.i(TAG, "mDNS service registered " + serviceInfo.getServiceName());
                }

                @Override
                public void onRegistrationFailed(NsdServiceInfo serviceInfo, int errorCode) {
                    Log.e(TAG, "mDNS registration failed " + errorCode);
                }

                @Override
                public void onServiceUnregistered(NsdServiceInfo serviceInfo) {}

                @Override
                public void onUnregistrationFailed(NsdServiceInfo serviceInfo, int errorCode) {}
            };

            nsdManager.registerService(serviceInfo, NsdManager.PROTOCOL_DNS_SD, nsdListener);
        } catch (Exception e) {
            Log.e(TAG, "mDNS registration error", e);
        }
    }

    private static String getIpAddresses() {
        StringBuilder builder = new StringBuilder();

        try {
            for (NetworkInterface networkInterface : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                for (InetAddress address : Collections.list(networkInterface.getInetAddresses())) {
                    if (!address.isLoopbackAddress()) {
                        if (builder.length() > 0) builder.append(", ");
                        builder.append(address.getHostAddress());
                    }
                }
            }
        } catch (Exception ignored) {}

        return builder.length() > 0 ? builder.toString() : "unknown";
    }
}
