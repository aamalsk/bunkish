package com.bunkish.app;

import java.io.IOException;
import java.util.Locale;

/** ExternalStorageProvider document IDs are volume:relative/path, not portable dataset paths. */
final class StorageLocation {
    static boolean containsDocument(String parentId, String childId) {
        parentId = parentId.toLowerCase(Locale.ROOT);
        childId = childId.toLowerCase(Locale.ROOT);
        return parentId.equals(childId) || childId.startsWith(parentId + (parentId.endsWith(":") ? "" : "/"));
    }

    static void requireSharedDirectory(String documentId) throws IOException {
        int separator = documentId.indexOf(':');
        String relative = documentId.substring(separator + 1).replace('\\', '/').toLowerCase(Locale.ROOT);
        if (relative.equals("android") || relative.startsWith("android/")) {
            throw new IOException("Choose a shared folder outside Android, such as Documents/Bunkish. App-specific Android folders can be deleted on uninstall.");
        }
    }
}
