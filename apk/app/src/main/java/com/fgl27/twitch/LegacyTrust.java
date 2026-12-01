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
 * along with SmartTwitchTV.  If not, see <https://github.com/fgl27/SmartTwitchTV/blob/master/LICENSE>.
 *
 */

package com.fgl27.twitch;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.cert.Certificate;
import java.security.cert.CertificateException;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.List;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.TrustManagerFactory;
import javax.net.ssl.X509TrustManager;

/**
 * Android 7.1 and older ship without ISRG Root X1/X2, so the Let's Encrypt chains that GitHub Pages and
 * GitHub release assets serve fail there. These helpers add the bundled ISRG roots (res/raw/isrg_roots.pem)
 * next to the system roots for the few connections that need them; chain, dates and hostname are still checked.
 * Pure Java on purpose: release/scripts/android-security-tests.js compiles and exercises it with javac.
 */
final class LegacyTrust {

    private static final String PEM_END = "-----END CERTIFICATE-----";

    private LegacyTrust() {}

    static List<X509Certificate> parsePemCertificates(InputStream in) throws IOException, GeneralSecurityException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] buffer = new byte[4096];
        int count;
        while ((count = in.read(buffer)) != -1) bytes.write(buffer, 0, count);
        String pem = new String(bytes.toByteArray(), StandardCharsets.US_ASCII);

        //One block at a time: multi-certificate PEM parsing differs between Android providers
        CertificateFactory factory = CertificateFactory.getInstance("X.509");
        List<X509Certificate> certificates = new ArrayList<>();
        int start;
        int from = 0;
        while ((start = pem.indexOf("-----BEGIN CERTIFICATE-----", from)) != -1) {
            int end = pem.indexOf(PEM_END, start);
            if (end == -1) break;
            from = end + PEM_END.length();
            byte[] block = (pem.substring(start, from) + "\n").getBytes(StandardCharsets.US_ASCII);
            certificates.add((X509Certificate) factory.generateCertificate(new ByteArrayInputStream(block)));
        }
        if (certificates.isEmpty()) throw new CertificateException("No PEM certificate found");
        return certificates;
    }

    //keyStore null means the platform's default roots
    static X509TrustManager trustManagerFor(KeyStore keyStore) throws GeneralSecurityException {
        TrustManagerFactory factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        factory.init(keyStore);
        for (TrustManager manager : factory.getTrustManagers()) {
            if (manager instanceof X509TrustManager) return (X509TrustManager) manager;
        }
        throw new GeneralSecurityException("No X509TrustManager available");
    }

    static X509TrustManager rootsTrustManager(List<X509Certificate> roots) throws IOException, GeneralSecurityException {
        KeyStore keyStore = KeyStore.getInstance(KeyStore.getDefaultType());
        keyStore.load(null, null);
        for (int i = 0; i < roots.size(); i++) {
            keyStore.setCertificateEntry("bundled-root-" + i, roots.get(i));
        }
        return trustManagerFor(keyStore);
    }

    //Server chains must validate against the system roots or, failing that, against the extra roots
    static X509TrustManager withExtraRoots(final X509TrustManager system, final X509TrustManager extra) {
        return new X509TrustManager() {
            @Override
            public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                system.checkClientTrusted(chain, authType);
            }

            @Override
            public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                try {
                    system.checkServerTrusted(chain, authType);
                } catch (CertificateException systemFailure) {
                    extra.checkServerTrusted(chain, authType);
                }
            }

            @Override
            public X509Certificate[] getAcceptedIssuers() {
                X509Certificate[] a = system.getAcceptedIssuers();
                X509Certificate[] b = extra.getAcceptedIssuers();
                X509Certificate[] all = new X509Certificate[a.length + b.length];
                System.arraycopy(a, 0, all, 0, a.length);
                System.arraycopy(b, 0, all, a.length, b.length);
                return all;
            }
        };
    }

    static SSLSocketFactory socketFactory(X509TrustManager trustManager) throws GeneralSecurityException {
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(null, new TrustManager[] { trustManager }, null);
        return context.getSocketFactory();
    }

    /**
     * Opens https://host:port/ with factory (default hostname verification) and reports whether that
     * validated server presented exactly expectedLeafDer as its leaf certificate. Any failure returns false.
     */
    static boolean serverPresentsLeaf(String host, int port, byte[] expectedLeafDer, SSLSocketFactory factory, int timeoutMs) {
        if (host == null || host.isEmpty() || expectedLeafDer == null || expectedLeafDer.length == 0 || factory == null) {
            return false;
        }

        HttpsURLConnection connection = null;
        try {
            connection = (HttpsURLConnection) new URL("https", host, port, "/").openConnection();
            connection.setSSLSocketFactory(factory);
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setConnectTimeout(timeoutMs);
            connection.setReadTimeout(timeoutMs);
            connection.setRequestMethod("HEAD");
            connection.connect();

            Certificate[] presented = connection.getServerCertificates();
            return presented != null && presented.length > 0 && MessageDigest.isEqual(presented[0].getEncoded(), expectedLeafDer);
        } catch (Throwable e) { //old platform HTTP stacks can throw Errors, never let one kill the caller's thread
            return false;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }
}
