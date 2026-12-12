package com.bunkish.app;

import static org.junit.Assert.*;
import java.io.IOException;
import org.junit.Test;

public class StorageLocationTest {
    @Test public void displaysSelectedSafLocationWithoutChangingCaseOrGuessingProviderPaths() {
        assertEquals("Internal storage / Documents/MyBunkish", StorageLocation.displayLocation("com.android.externalstorage.documents", "primary:Documents/MyBunkish"));
        assertEquals("Storage volume 1234-ABCD / School/Bunkish", StorageLocation.displayLocation("com.android.externalstorage.documents", "1234-ABCD:School/Bunkish"));
        assertEquals("Internal storage", StorageLocation.displayLocation("com.android.externalstorage.documents", "primary:"));
        assertEquals("custom.provider / opaque-id", StorageLocation.displayLocation("custom.provider", "opaque-id"));
    }

    @Test public void sharedStorageContainmentIsCaseInsensitiveAndKeepsPathBoundaries() {
        assertTrue(StorageLocation.containsDocument("primary:Documents/Bunkish", "PRIMARY:documents/BUNKISH/semesters"));
        assertTrue(StorageLocation.containsDocument("primary:documents/bunkish", "primary:Documents/Bunkish"));
        assertFalse(StorageLocation.containsDocument("primary:Documents/Bunkish", "primary:Documents/Bunkish-other"));
    }
    @Test public void identifiesNestedFoldersWithoutConfusingSiblingsOrVolumes() {
        assertTrue(StorageLocation.containsDocument("primary:Documents/Bunkish", "primary:Documents/Bunkish"));
        assertTrue(StorageLocation.containsDocument("primary:Documents/Bunkish", "primary:Documents/Bunkish/semesters/data.json"));
        assertTrue(StorageLocation.containsDocument("primary:", "primary:Documents/Bunkish"));
        assertFalse(StorageLocation.containsDocument("primary:Documents/Bunkish", "primary:Documents/Bunkish-testing"));
        assertFalse(StorageLocation.containsDocument("primary:Documents/Bunkish", "other:Documents/Bunkish/data.json"));
        assertFalse(StorageLocation.containsDocument("primary:Documents/Bunkish", "primary:Documents"));
    }

    @Test public void excludesAppManagedStorageAndAcceptsPortableSharedFolders() throws Exception {
        for (String id : new String[] { "primary:Android", "primary:Android/data/com.bunkish.app/files", "primary:Android/obb/com.bunkish.app", "1234-ABCD:Android/media/com.bunkish.app", "primary:android/DATA/another.app" }) {
            assertThrows(id, IOException.class, () -> StorageLocation.requireSharedDirectory(id));
        }
        for (String id : new String[] { "primary:Documents/Bunkish", "1234-ABCD:School/Bunkish", "primary:AndroidExamples" }) {
            StorageLocation.requireSharedDirectory(id);
        }
    }
}
