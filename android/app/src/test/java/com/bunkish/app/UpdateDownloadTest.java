package com.bunkish.app;

import org.junit.Test;
import static org.junit.Assert.*;
import java.io.*;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.*;

public class UpdateDownloadTest {
    private final byte[] data = "hello".getBytes(StandardCharsets.UTF_8);
    private final String digest = "sha256:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

    @Test public void deletesAbandonedAndCancelledFilesWithoutDeletingThrottleCache() throws Exception {
        File directory = java.nio.file.Files.createTempDirectory("bunkish-update-test").toFile();
        try {
            new File(directory, "Bunkish.apk.part").createNewFile();
            new File(directory, "Bunkish.apk").createNewFile();
            new File(directory, "last-check").createNewFile();
            assertTrue(UpdateDownload.deletePackages(directory));
            assertFalse(new File(directory, "Bunkish.apk.part").exists());
            assertFalse(new File(directory, "Bunkish.apk").exists());
            assertTrue(new File(directory, "last-check").exists());
            assertTrue(UpdateDownload.deletePackages(directory));
        } finally { for (File file : directory.listFiles()) file.delete(); directory.delete(); }
    }
    @Test public void streamsRealBytesAndProgress() throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream(); List<Long> progress = new ArrayList<>();
        UpdateDownload.copy(new ByteArrayInputStream(data), out, data.length, digest, () -> false, progress::add);
        assertArrayEquals(data, out.toByteArray()); assertEquals(Long.valueOf(5), progress.get(progress.size() - 1));
    }
    @Test public void rejectsWrongSizeChecksumMissingMetadataAndCancellation() throws Exception {
        rejects(4, digest, false); rejects(6, digest, false); rejects(5, "sha256:" + "0".repeat(64), false);
        rejects(5, null, false); rejects(5, "md5:abc", false); rejects(5, digest, true);
    }
    private void rejects(long size, String hash, boolean cancelled) throws Exception {
        try { UpdateDownload.copy(new ByteArrayInputStream(data), new ByteArrayOutputStream(), size, hash, () -> cancelled, n -> {}); fail("Expected a verification failure"); }
        catch (IOException expected) { assertFalse(expected.getMessage().isEmpty()); }
    }
    @Test public void propagatesInterruptedInputAndDiskFull() throws Exception {
        InputStream broken = new InputStream() { public int read() throws IOException { throw new IOException("Interrupted"); } };
        try { UpdateDownload.copy(broken, new ByteArrayOutputStream(), 5, digest, () -> false, n -> {}); fail(); }
        catch (IOException expected) { assertEquals("Interrupted", expected.getMessage()); }
        OutputStream full = new OutputStream() { public void write(int b) throws IOException { throw new IOException("No space"); } };
        try { UpdateDownload.copy(new ByteArrayInputStream(data), full, 5, digest, () -> false, n -> {}); fail(); }
        catch (IOException expected) { assertEquals("No space", expected.getMessage()); }
    }
    @Test public void cancellationStopsBeforeAnotherReadAndRetryTruncatesPartialBytes() throws Exception {
        File partial = File.createTempFile("bunkish-retry", ".apk.part");
        boolean[] cancelled = { false };
        int[] reads = { 0 };
        InputStream input = new ByteArrayInputStream(data) {
            @Override public synchronized int read(byte[] buffer, int offset, int length) {
                reads[0]++;
                return super.read(buffer, offset, Math.min(length, 2));
            }
        };
        try {
            try (FileOutputStream out = new FileOutputStream(partial)) {
                try {
                    UpdateDownload.copy(input, out, data.length, digest, () -> cancelled[0], n -> cancelled[0] = true);
                    fail("Expected cancellation");
                } catch (IOException expected) { assertEquals("Download cancelled.", expected.getMessage()); }
            }
            assertEquals(1, reads[0]); assertEquals(2, partial.length());
            try (FileOutputStream out = new FileOutputStream(partial)) {
                UpdateDownload.copy(new ByteArrayInputStream(data), out, data.length, digest, () -> false, n -> {});
            }
            assertArrayEquals(data, java.nio.file.Files.readAllBytes(partial.toPath()));
            InputStream unreadable = new InputStream() {
                @Override public int read() { fail("An already cancelled download must not read"); return -1; }
            };
            try {
                UpdateDownload.copy(unreadable, new ByteArrayOutputStream(), data.length, digest, () -> true, n -> {});
                fail("Expected cancellation");
            } catch (IOException expected) { assertEquals("Download cancelled.", expected.getMessage()); }
        } finally { partial.delete(); }
    }
    @Test public void restrictsInitialAddressAndRedirectsToHttpsGitHubHosts() throws Exception {
        UpdateDownload.validateUrl(new URL("https://github.com/aamalsk/bunkish/releases/download/v0.1.1/Bunkish.apk"), true);
        UpdateDownload.validateUrl(new URL("https://release-assets.githubusercontent.com/github-production-release-asset/1?sig=test"), false);
        for (String address : new String[] { "http://github.com/aamalsk/bunkish/releases/download/v0.1.1/Bunkish.apk", "https://evil.example/update.apk", "https://github.com:444/aamalsk/bunkish/releases/download/v0.1.1/Bunkish.apk", "https://user@github.com/aamalsk/bunkish/releases/download/v0.1.1/Bunkish.apk", "https://github.com/other/repo/releases/download/v0.1.1/Bunkish.apk" }) {
            try { UpdateDownload.validateUrl(new URL(address), true); fail(address); } catch (IOException expected) { }
        }
        try { UpdateDownload.validateUrl(new URL("https://release-assets.githubusercontent.com.evil.example/update.apk"), false); fail(); } catch (IOException expected) { }
    }
}
