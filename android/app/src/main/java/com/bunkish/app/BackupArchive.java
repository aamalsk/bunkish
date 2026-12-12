package com.bunkish.app;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.zip.CRC32;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/** Bounded, read-only extraction. No archive path is ever written to disk. */
final class BackupArchive {
    static final int MAX_FILE_BYTES = 8 * 1024 * 1024;
    static final int MAX_TOTAL_BYTES = 32 * 1024 * 1024;
    static final int MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
    static final int MAX_ENTRIES = 4096;
    // A portable tree has at most one semester directory per file, plus a wrapper.
    static final int MAX_TREE_ENTRIES = MAX_ENTRIES * 2;
    // Reserve before/after active trees and staged copies, their directories,
    // transaction parents and all three journal metadata files. Match file-storage.js.
    static final int MAX_STORAGE_ENTRIES = MAX_ENTRIES * 8 + 8;
    static final int MAX_STORAGE_BYTES = MAX_TOTAL_BYTES * 4 + MAX_FILE_BYTES * 3;
    static final int MAX_DEPTH = 16;

    static void validatePath(String path) throws IOException {
        String[] parts = path.split("/", -1);
        if (path.isEmpty() || path.length() > 1024 || path.contains("\\") || path.contains(":")
            || path.indexOf('\0') >= 0 || parts.length > MAX_DEPTH) throw new IOException("The backup contains an unsafe path.");
        for (String part : parts) {
            if (part.isEmpty() || part.equals(".") || part.equals("..")) throw new IOException("The backup contains an unsafe path.");
        }
    }

    static String text(byte[] bytes) throws IOException {
        try {
            return StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString();
        } catch (CharacterCodingException error) { throw new IOException("A backup file contains invalid UTF-8.", error); }
    }

    static byte[] read(InputStream input, int limit) throws IOException {
        if (input == null) throw new IOException("The selected backup could not be read.");
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int count;
        while ((count = input.read(buffer)) != -1) {
            if (output.size() + count > limit) throw new IOException("The backup exceeds the supported size limit.");
            output.write(buffer, 0, count);
        }
        return output.toByteArray();
    }

    static void writeZip(File destination, Map<String, String> files) throws IOException {
        int total = 0;
        if (files.size() > MAX_ENTRIES) throw new IOException("Too many backup files.");
        try (java.util.zip.ZipOutputStream output = new java.util.zip.ZipOutputStream(new java.io.FileOutputStream(destination))) {
            for (Map.Entry<String, String> item : files.entrySet()) {
                validatePath(item.getKey());
                byte[] bytes = item.getValue().getBytes(StandardCharsets.UTF_8);
                total += bytes.length;
                if (!item.getKey().endsWith(".json") || bytes.length > MAX_FILE_BYTES || total > MAX_TOTAL_BYTES) throw new IOException("Unsupported or oversized backup.");
                output.putNextEntry(new ZipEntry(item.getKey()));
                output.write(bytes);
                output.closeEntry();
            }
        }
        if (!files.equals(readZip(destination))) throw new IOException("Backup ZIP validation failed.");
    }

    static Map<String, String> readZip(File file) throws IOException {
        if (file.length() > MAX_ARCHIVE_BYTES) throw new IOException("The ZIP file is too large.");
        Map<String, String> files = new LinkedHashMap<>();
        Set<String> paths = new HashSet<>();
        int total = 0;
        int entries = 0;
        // ZipFile requires a valid central directory; truncated ZIPs cannot appear complete.
        try (ZipFile zip = new ZipFile(file)) {
            Enumeration<? extends ZipEntry> iterator = zip.entries();
            while (iterator.hasMoreElements()) {
                ZipEntry entry = iterator.nextElement();
                if (++entries > MAX_TREE_ENTRIES) throw new IOException("The backup contains too many entries.");
                String name = entry.getName();
                String path = entry.isDirectory() ? name.substring(0, name.length() - 1) : name;
                validatePath(path);
                if (!paths.add(path)) throw new IOException("The ZIP contains duplicate paths.");
                if (entry.isDirectory()) continue;
                if (files.size() >= MAX_ENTRIES) throw new IOException("The backup contains too many files.");
                if (entry.getSize() < 0 || entry.getSize() > MAX_FILE_BYTES) throw new IOException("A backup file is too large or invalid.");
                byte[] bytes;
                try (InputStream input = zip.getInputStream(entry)) {
                    bytes = read(input, Math.min(MAX_FILE_BYTES, MAX_TOTAL_BYTES - total));
                }
                total += bytes.length;
                CRC32 crc = new CRC32();
                crc.update(bytes);
                if (entry.getSize() != bytes.length || entry.getCrc() != crc.getValue()) throw new IOException("The ZIP is corrupted (checksum mismatch).");
                if (!path.endsWith(".json")) throw new IOException("The backup contains an unsupported file: " + path);
                files.put(path, text(bytes));
            }
        }
        return files;
    }
}
