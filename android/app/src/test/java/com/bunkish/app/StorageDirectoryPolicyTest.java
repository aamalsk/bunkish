package com.bunkish.app;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import org.junit.Test;

public class StorageDirectoryPolicyTest {
    @Test
    public void acceptsOnlyRequestedDocumentsLocations() {
        assertTrue(StorageDirectoryPolicy.isAllowed("primary:Documents"));
        assertTrue(StorageDirectoryPolicy.isAllowed("primary:Documents/Bunkish"));
        assertFalse(StorageDirectoryPolicy.isAllowed("primary:"));
        assertFalse(StorageDirectoryPolicy.isAllowed("primary:Download"));
        assertFalse(StorageDirectoryPolicy.isAllowed("primary:Documents/Other"));
        assertFalse(StorageDirectoryPolicy.isAllowed("primary:Documents/Bunkish/Other"));
        assertFalse(StorageDirectoryPolicy.isAllowed("ABCD:Documents"));
        assertFalse(StorageDirectoryPolicy.isAllowed(null));
    }
}
