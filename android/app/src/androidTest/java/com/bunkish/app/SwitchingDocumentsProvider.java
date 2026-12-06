package com.bunkish.app;

import android.content.Intent;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.Binder;
import android.os.Process;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import android.provider.DocumentsContract.Root;
import android.provider.DocumentsProvider;
import java.io.File;
import java.io.FileNotFoundException;
import java.nio.charset.StandardCharsets;
import java.io.FileOutputStream;

/** Instrumentation-only local SAF provider. Every fixture lives in test cache. */
public class SwitchingDocumentsProvider extends DocumentsProvider {
    public static class Other extends SwitchingDocumentsProvider {}
    private static final String[] COLUMNS = { Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME,
        Document.COLUMN_MIME_TYPE, Document.COLUMN_FLAGS, Document.COLUMN_SIZE };
    private File base;
    private String editOnWrite;
    private String editTarget;
    private String editText;

    @Override public boolean onCreate() {
        try {
            // Android cache paths can use an alias such as /data/user/0 while
            // getCanonicalFile() resolves descendants through /data/data.
            base = new File(getContext().getCacheDir(), "switching-provider-" + getClass().getSimpleName()).getCanonicalFile();
            return base.isDirectory() || base.mkdirs();
        } catch (java.io.IOException error) { return false; }
    }
    private File file(String id) throws FileNotFoundException {
        try {
            File result = new File(base, id).getCanonicalFile();
            if (!id(result).equals(id)) throw new FileNotFoundException("Unsafe test ID");
            return result;
        } catch (java.io.IOException error) { throw new FileNotFoundException(error.getMessage()); }
    }
    private String id(File file) throws FileNotFoundException {
        try {
            String path = file.getCanonicalPath();
            String prefix = base.getPath() + "/";
            if (!path.startsWith(prefix)) throw new FileNotFoundException("Unsafe test path");
            return path.substring(prefix.length());
        } catch (java.io.IOException error) { throw new FileNotFoundException(error.getMessage()); }
    }
    private void write(File file, String text) throws java.io.IOException {
        try (FileOutputStream output = new FileOutputStream(file)) { output.write(text.getBytes(StandardCharsets.UTF_8)); }
    }
    private void row(MatrixCursor cursor, String id) throws FileNotFoundException {
        File file = file(id);
        MatrixCursor.RowBuilder row = cursor.newRow();
        for (String column : cursor.getColumnNames()) {
            Object value = null;
            if (Document.COLUMN_DOCUMENT_ID.equals(column)) value = id;
            if (Document.COLUMN_DISPLAY_NAME.equals(column)) value = file.getName();
            if (Document.COLUMN_MIME_TYPE.equals(column)) value = file.isDirectory() ? Document.MIME_TYPE_DIR : "application/json";
            if (Document.COLUMN_SIZE.equals(column)) value = file.length();
            if (Document.COLUMN_FLAGS.equals(column)) value = Document.FLAG_SUPPORTS_WRITE | Document.FLAG_SUPPORTS_DELETE | (file.isDirectory() ? Document.FLAG_DIR_SUPPORTS_CREATE : 0);
            row.add(value);
        }
    }
    @Override public Cursor queryRoots(String[] projection) {
        MatrixCursor cursor = new MatrixCursor(new String[] { Root.COLUMN_ROOT_ID, Root.COLUMN_DOCUMENT_ID, Root.COLUMN_TITLE, Root.COLUMN_FLAGS });
        cursor.addRow(new Object[] { "tests", "fixtures", "Isolated switching tests", Root.FLAG_SUPPORTS_CREATE });
        return cursor;
    }
    @Override public Cursor queryDocument(String id, String[] projection) throws FileNotFoundException {
        MatrixCursor cursor = new MatrixCursor(projection == null ? COLUMNS : projection);
        row(cursor, id);
        return cursor;
    }
    @Override public Cursor queryChildDocuments(String parent, String[] projection, String sortOrder) throws FileNotFoundException {
        MatrixCursor cursor = new MatrixCursor(projection == null ? COLUMNS : projection);
        File[] children = file(parent).listFiles();
        if (children == null) throw new FileNotFoundException("Test folder unavailable");
        for (File child : children) row(cursor, id(child));
        return cursor;
    }
    @Override public boolean isChildDocument(String parent, String child) {
        try {
            File directory = file(parent);
            return directory.isDirectory() && file(child).getPath().startsWith(directory.getPath() + "/");
        } catch (FileNotFoundException error) { return false; }
    }
    @Override public String createDocument(String parent, String mime, String name) throws FileNotFoundException {
        if (name.contains("/") || name.equals("..")) throw new FileNotFoundException("Unsafe test name");
        File child = new File(file(parent), name);
        try {
            if (Document.MIME_TYPE_DIR.equals(mime)) { if (!child.mkdir()) throw new java.io.IOException("Directory exists"); }
            else if (!child.createNewFile()) throw new java.io.IOException("File exists");
            return id(child);
        } catch (java.io.IOException error) { throw new FileNotFoundException(error.getMessage()); }
    }
    private void remove(File file) throws FileNotFoundException {
        File[] children = file.listFiles();
        if (children != null) for (File child : children) remove(child);
        if (file.exists() && !file.delete()) throw new FileNotFoundException("Test cleanup failed");
    }
    @Override public void deleteDocument(String id) throws FileNotFoundException { remove(file(id)); }
    private void revokeFixtures(String authority, File directory) throws FileNotFoundException {
        if (!directory.isDirectory()) return;
        File[] children = directory.listFiles();
        if (children != null) for (File child : children) revokeFixtures(authority, child);
        getContext().revokeUriPermission(DocumentsContract.buildTreeDocumentUri(authority, id(directory)),
            Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
    }
    @Override public ParcelFileDescriptor openDocument(String id, String mode, CancellationSignal signal) throws FileNotFoundException {
        if (id.equals(editOnWrite) && mode.contains("w")) {
            editOnWrite = null;
            try { write(file(editTarget), editText); }
            catch (java.io.IOException error) { throw new FileNotFoundException(error.getMessage()); }
        }
        return ParcelFileDescriptor.open(file(id), ParcelFileDescriptor.parseMode(mode));
    }
    @Override public Bundle call(String method, String arg, Bundle extras) {
        if (method.startsWith("android:")) return super.call(method, arg, extras);
        if (Binder.getCallingUid() != Process.myUid()) throw new SecurityException("Fixture control requires provider ownership");
        // A fixture grants a real temporary/persistable tree permission to the
        // target app UID. No production provider or user directory is touched.
        try {
            String authority = extras.getString("authority");
            String id = extras.getString("id");
            Uri tree = DocumentsContract.buildTreeDocumentUri(authority, id);
            int rw = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
            if (method.equals("fixture") || method.equals("prepare")) {
                File directory = file(id);
                if (!directory.mkdirs()) throw new java.io.IOException("Fixture already exists");
                write(new File(directory, "manifest.json"), "{\"fixture\":\"" + id + "\"}\n");
                write(new File(directory, "app-settings.json"), "{}\n");
            }
            if (method.equals("arm-write-edit")) {
                editOnWrite = id + "/" + extras.getString("onWrite");
                editTarget = id + "/" + extras.getString("target");
                editText = extras.getString("text");
            } else if (method.equals("fixture") || method.equals("grant")) {
                getContext().grantUriPermission(extras.getString("package"), tree,
                    rw | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            } else if (method.equals("revoke")) getContext().revokeUriPermission(tree, rw);
            else if (method.equals("cleanup")) { revokeFixtures(authority, file(id)); remove(file(id)); }
            else if (!method.equals("prepare")) throw new IllegalArgumentException("Unknown fixture call");
            Bundle result = new Bundle(); result.putParcelable("tree", tree); return result;
        } catch (java.io.IOException error) { throw new IllegalStateException(error); }
    }
}
