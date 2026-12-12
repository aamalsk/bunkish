package com.bunkish.app;

import java.io.IOException;
import java.util.Locale;

/** ExternalStorageProvider document IDs are volume:relative/path, not portable dataset paths. */
final class StorageLocation {
    static String displayLocation(String authority, String documentId) {
        if ("com.android.externalstorage.documents".equals(authority)) {
            int separator = documentId.indexOf(':');
            if (separator >= 0) {
                String volume = documentId.substring(0, separator);
                String path = documentId.substring(separator + 1);
                String label = "primary".equalsIgnoreCase(volume) ? "Internal storage" : "Storage volume " + volume;
                return path.isEmpty() ? label : label + " / " + path;
            }
        }
        // Other providers may use opaque IDs rather than filesystem paths.
        return authority + " / " + documentId;
    }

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
