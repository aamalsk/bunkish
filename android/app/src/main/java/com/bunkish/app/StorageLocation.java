package com.bunkish.app;

import java.io.IOException;
import java.util.Locale;

/** ExternalStorageProvider document IDs are volume:relative/path, not portable dataset paths. */
final class StorageLocation {
    static void requireSharedDirectory(String documentId) throws IOException {
        int separator = documentId.indexOf(':');
        String relative = documentId.substring(separator + 1).replace('\\', '/').toLowerCase(Locale.ROOT);
        if (relative.equals("android") || relative.startsWith("android/")) {
            throw new IOException("Choose a shared folder outside Android, such as Documents/Bunkish. App-specific Android folders can be deleted on uninstall.");
        }
    }
}
