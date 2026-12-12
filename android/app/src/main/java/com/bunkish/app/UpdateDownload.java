package com.bunkish.app;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.security.MessageDigest;
import java.util.function.BooleanSupplier;

/** Streaming and verification primitives kept independent of Android for tests. */
final class UpdateDownload {
    interface Progress { void report(long bytes); }

    static boolean deletePackages(File directory) {
        boolean removed = true;
        for (String name : new String[] { "Bunkish.apk.part", "Bunkish.apk" }) {
            File file = new File(directory, name);
            if (file.exists() && !file.delete()) removed = false;
        }
        return removed;
    }

    static void validateUrl(URL url, boolean initial) throws IOException {
        String host = url.getHost();
        boolean allowed = host.equals("github.com") || host.equals("release-assets.githubusercontent.com")
            || host.equals("objects.githubusercontent.com") || host.equals("github-releases.githubusercontent.com");
        if (!url.getProtocol().equals("https") || url.getUserInfo() != null || (url.getPort() != -1 && url.getPort() != 443)
            || !allowed || (initial && (!host.equals("github.com") || !url.getPath().matches("/aamalsk/bunkish/releases/download/[^/]+/Bunkish\\.apk") || url.getQuery() != null))) {
            throw new IOException("Unsafe APK download address.");
        }
    }

    static void copy(InputStream input, OutputStream output, long expected, String digest,
                     BooleanSupplier cancelled, Progress progress) throws Exception {
        if (expected <= 0 || digest == null || !digest.matches("sha256:[a-fA-F0-9]{64}")) throw new IOException("Missing APK verification metadata.");
        MessageDigest hash = MessageDigest.getInstance("SHA-256");
        byte[] buffer = new byte[32768];
        long count = 0;
        int read;
        while (true) {
            if (cancelled.getAsBoolean()) throw new IOException("Download cancelled.");
            read = input.read(buffer);
            if (read == -1) break;
            if (cancelled.getAsBoolean()) throw new IOException("Download cancelled.");
            count += read;
            if (count > expected) throw new IOException("APK size does not match the release.");
            output.write(buffer, 0, read);
            hash.update(buffer, 0, read);
            progress.report(count);
        }
        if (cancelled.getAsBoolean()) throw new IOException("Download cancelled.");
        if (count != expected) throw new IOException("APK download was interrupted or its size is incorrect.");
        StringBuilder actual = new StringBuilder();
        for (byte b : hash.digest()) actual.append(String.format("%02x", b & 255));
        if (!actual.toString().equalsIgnoreCase(digest.substring(7))) throw new IOException("APK checksum verification failed.");
    }
}
