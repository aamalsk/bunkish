package com.bunkish.app;

/** Restricts the test data to the requested user-visible internal Documents folder. */
public final class StorageDirectoryPolicy {
    private StorageDirectoryPolicy() {}

    public static boolean isAllowed(String documentId) {
        return "primary:Documents".equals(documentId) || "primary:Documents/Bunkish".equals(documentId);
    }
}
