package com.bunkish.app;

import static org.junit.Assert.*;
import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.zip.CRC32;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class BackupArchiveTest {
    @Rule public TemporaryFolder temporary = new TemporaryFolder();

    private File zip(Map<String, byte[]> entries, boolean stored) throws Exception {
        File file = temporary.newFile();
        try (ZipOutputStream output = new ZipOutputStream(Files.newOutputStream(file.toPath()))) {
            for (Map.Entry<String, byte[]> item : entries.entrySet()) {
                ZipEntry entry = new ZipEntry(item.getKey());
                if (stored) {
                    CRC32 crc = new CRC32();
                    crc.update(item.getValue());
                    entry.setMethod(ZipEntry.STORED);
                    entry.setSize(item.getValue().length);
                    entry.setCrc(crc.getValue());
                }
                output.putNextEntry(entry);
                output.write(item.getValue());
                output.closeEntry();
            }
        }
        return file;
    }

    private byte[] bytes(String value) { return value.getBytes(StandardCharsets.UTF_8); }

    @Test public void createsAndReopensCompleteReadableZipWithoutChangingSource() throws Exception {
        Map<String, String> source = new LinkedHashMap<>();
        source.put("manifest.json", "{\"format\":\"bunkish-folder\"}");
        source.put("app-settings.json", "{\"theme\":\"dark\"}");
        source.put("semesters/index.json", "{\"name\":\"Semester ✨\"}");
        source.put("semesters/id/attendance.json", "{\"records\":{}}");
        Map<String, String> original = new LinkedHashMap<>(source);
        File file = temporary.newFile();
        BackupArchive.writeZip(file, source);
        assertEquals(original, BackupArchive.readZip(file));
        assertEquals(original, source);
    }

    @Test public void refusesUnsafeAndOversizedBackupCreation() throws Exception {
        File file = temporary.newFile();
        assertThrows(IOException.class, () -> BackupArchive.writeZip(file, Map.of("../manifest.json", "{}")));
        assertThrows(IOException.class, () -> BackupArchive.writeZip(file, Map.of("image.png", "{}")));
        assertThrows(IOException.class, () -> BackupArchive.writeZip(file, Map.of("large.json", "x".repeat(BackupArchive.MAX_FILE_BYTES + 1))));
    }

    @Test public void extractsStoredAndCompressedWrappedBackupsWithoutWritingArchivePaths() throws Exception {
        Map<String, byte[]> entries = new LinkedHashMap<>();
        entries.put("Bunkish/", new byte[0]);
        entries.put("Bunkish/manifest.json", bytes("{\"name\":\"Semester ✨\"}"));
        entries.put("Bunkish/semesters/id/subject-settings.json", bytes("{}"));
        for (boolean stored : new boolean[] { true, false }) {
            Map<String, String> files = BackupArchive.readZip(zip(entries, stored));
            assertEquals(2, files.size());
            assertEquals("{\"name\":\"Semester ✨\"}", files.get("Bunkish/manifest.json"));
        }
    }

    @Test public void rejectsTruncatedAndNonZipInputs() throws Exception {
        File file = zip(Map.of("manifest.json", bytes("{}")), false);
        try (RandomAccessFile random = new RandomAccessFile(file, "rw")) { random.setLength(file.length() - 12); }
        assertThrows(IOException.class, () -> BackupArchive.readZip(file));
        File other = temporary.newFile();
        Files.write(other.toPath(), bytes("not a zip"));
        assertThrows(IOException.class, () -> BackupArchive.readZip(other));
    }

    @Test public void verifiesCrcEvenWhenTheChangedDataIsStillReadable() throws Exception {
        File file = zip(Map.of("manifest.json", bytes("{\"ok\":true}")), true);
        byte[] content = Files.readAllBytes(file.toPath());
        // Stored entry data starts after the 30-byte header and its UTF-8 file name.
        content[30 + "manifest.json".length() + 6] ^= 1;
        Files.write(file.toPath(), content);
        assertThrows(IOException.class, () -> BackupArchive.readZip(file));
    }

    @Test public void rejectsTraversalAbsolutePathsUnsupportedFilesAndInvalidText() throws Exception {
        for (String path : new String[] { "../manifest.json", "/manifest.json", "C:/manifest.json", "a\\manifest.json", "a/./manifest.json", "image.png", "a//manifest.json" }) {
            File file = zip(Map.of(path, bytes("{}")), false);
            assertThrows(path, IOException.class, () -> BackupArchive.readZip(file));
        }
        File invalidText = zip(Map.of("manifest.json", new byte[] { (byte) 0xc3, 0x28 }), false);
        assertThrows(IOException.class, () -> BackupArchive.readZip(invalidText));
    }

    @Test public void rejectsDuplicatePaths() throws Exception {
        File file = zip(Map.of("a.json", bytes("{}"), "b.json", bytes("{}")), true);
        byte[] content = Files.readAllBytes(file.toPath());
        byte[] name = bytes("b.json");
        for (int index = 0; index <= content.length - name.length; index++) {
            boolean matches = true;
            for (int offset = 0; offset < name.length; offset++) matches &= content[index + offset] == name[offset];
            if (matches) content[index] = 'a';
        }
        Files.write(file.toPath(), content);
        assertThrows(IOException.class, () -> BackupArchive.readZip(file));
    }

    @Test public void boundsIndividualFilesTotalExtractionAndCompressedInput() throws Exception {
        File oversized = zip(Map.of("large.json", new byte[BackupArchive.MAX_FILE_BYTES + 1]), false);
        assertThrows(IOException.class, () -> BackupArchive.readZip(oversized));
        Map<String, byte[]> entries = new LinkedHashMap<>();
        byte[] block = new byte[BackupArchive.MAX_FILE_BYTES];
        for (int index = 0; index < 5; index++) entries.put(index + ".json", block);
        File tooMuch = zip(entries, false);
        assertThrows(IOException.class, () -> BackupArchive.readZip(tooMuch));
        File huge = temporary.newFile();
        try (RandomAccessFile random = new RandomAccessFile(huge, "rw")) { random.setLength(BackupArchive.MAX_ARCHIVE_BYTES + 1L); }
        assertThrows(IOException.class, () -> BackupArchive.readZip(huge));
    }

    @Test public void readsMaximumFileCountWithDirectoriesAndOptionalWrapper() throws Exception {
        for (String prefix : new String[] { "", "Bunkish/" }) {
            Map<String, byte[]> entries = new LinkedHashMap<>();
            if (!prefix.isEmpty()) entries.put(prefix, new byte[0]);
            entries.put(prefix + "manifest.json", bytes("{}"));
            entries.put(prefix + "app-settings.json", bytes("{}"));
            entries.put(prefix + "semesters/", new byte[0]);
            entries.put(prefix + "semesters/index.json", bytes("{}"));
            for (int index = 0; index < BackupArchive.MAX_ENTRIES - 3; index++) {
                String directory = prefix + "semesters/" + java.util.UUID.randomUUID() + "/";
                entries.put(directory, new byte[0]);
                entries.put(directory + "subject-settings.json", bytes("{}"));
            }
            assertEquals(BackupArchive.MAX_ENTRIES, BackupArchive.readZip(zip(entries, false)).size());
        }
    }

    @Test public void stillBoundsDirectoryOnlyArchives() throws Exception {
        Map<String, byte[]> entries = new LinkedHashMap<>();
        for (int index = 0; index <= BackupArchive.MAX_ENTRIES * 2; index++) entries.put(index + "/", new byte[0]);
        assertThrows(IOException.class, () -> BackupArchive.readZip(zip(entries, false)));
    }

    @Test public void boundsDepthAndEntryCount() throws Exception {
        File deep = zip(Map.of("a/".repeat(BackupArchive.MAX_DEPTH) + "manifest.json", bytes("{}")), false);
        assertThrows(IOException.class, () -> BackupArchive.readZip(deep));
        Map<String, byte[]> entries = new LinkedHashMap<>();
        for (int index = 0; index <= BackupArchive.MAX_ENTRIES; index++) entries.put(index + ".json", new byte[0]);
        File many = zip(entries, false);
        assertThrows(IOException.class, () -> BackupArchive.readZip(many));
    }
}
