package com.bunkish.app;

import static org.junit.Assert.*;
import java.io.IOException;
import org.junit.Test;

public class StorageLocationTest {
    @Test public void excludesAppManagedStorageAndAcceptsPortableSharedFolders() throws Exception {
        for (String id : new String[] { "primary:Android", "primary:Android/data/com.bunkish.app/files", "primary:Android/obb/com.bunkish.app", "1234-ABCD:Android/media/com.bunkish.app", "primary:android/DATA/another.app" }) {
            assertThrows(id, IOException.class, () -> StorageLocation.requireSharedDirectory(id));
        }
        for (String id : new String[] { "primary:Documents/Bunkish", "1234-ABCD:School/Bunkish", "primary:AndroidExamples" }) {
            StorageLocation.requireSharedDirectory(id);
        }
    }
}
