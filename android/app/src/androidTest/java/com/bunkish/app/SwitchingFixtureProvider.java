package com.bunkish.app;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Binder;
import android.os.Bundle;
import android.os.Process;

/** Test APK control plane. Document I/O still uses the protected SAF providers. */
public class SwitchingFixtureProvider extends ContentProvider {
    private static final String TARGET = "com.bunkish.app";
    private static final String AUTHORITY = "com.bunkish.app.test.switching";

    @Override public boolean onCreate() { return true; }

    @Override public Bundle call(String method, String arg, Bundle extras) {
        // Instrumentation runs as the target UID, even with the test APK Context.
        // Only that app, signed with the test APK's certificate, may request fixtures.
        PackageManager packages = getContext().getPackageManager();
        if (!TARGET.equals(getCallingPackage())
            || packages.checkSignatures(Binder.getCallingUid(), Process.myUid()) != PackageManager.SIGNATURE_MATCH) {
            throw new SecurityException("Only the instrumented app may control fixtures");
        }
        String authority = extras.getString("authority");
        String id = extras.getString("id");
        if ((!AUTHORITY.equals(authority) && !(AUTHORITY + ".other").equals(authority))
            || id == null || !id.matches("run-[0-9a-f-]{36}(/[A-Za-z0-9_-]+)*")) {
            throw new IllegalArgumentException("Not an isolated test fixture");
        }
        if (!method.equals("fixture") && !method.equals("prepare") && !method.equals("grant")
            && !method.equals("revoke") && !method.equals("cleanup") && !method.equals("arm-write-edit")) {
            throw new IllegalArgumentException("Unknown fixture call");
        }
        if (method.equals("arm-write-edit") && (!extras.getString("onWrite", "").matches("(manifest|app-settings)\\.json")
            || !extras.getString("target", "").matches("(manifest|app-settings)\\.json"))) {
            throw new IllegalArgumentException("Not a fixture document");
        }
        Bundle request = new Bundle(extras);
        request.putString("package", TARGET);
        // The provider owner issues the grant, rather than forwarding the target's
        // identity (which correctly has no provider access before the first grant).
        long identity = Binder.clearCallingIdentity();
        try {
            return getContext().getContentResolver().call(Uri.parse("content://" + authority), method, null, request);
        } finally { Binder.restoreCallingIdentity(identity); }
    }

    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String sort) {
        throw new UnsupportedOperationException();
    }
    @Override public String getType(Uri uri) { throw new UnsupportedOperationException(); }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) {
        throw new UnsupportedOperationException();
    }
    @Override public int delete(Uri uri, String selection, String[] args) { throw new UnsupportedOperationException(); }
}
