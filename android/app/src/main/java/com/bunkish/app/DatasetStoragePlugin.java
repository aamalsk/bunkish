package com.bunkish.app;

import android.app.Activity;
import android.content.Intent;
import android.content.UriPermission;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.system.Os;
import android.system.OsConstants;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.json.JSONArray;
import org.json.JSONObject;

/** Only permission references and temporary ZIPs are private. All dataset writes use SAF. */
@CapacitorPlugin(name = "DatasetStorage")
public class DatasetStoragePlugin extends Plugin {
    private static final String CORRUPT_PREFIX = "\u0000bunkish-invalid-utf8:";
    private Uri candidate;
    private int candidateFlags;
    private volatile boolean pickerOpen;
    private final Map<String, Uri> documents = new HashMap<>();

    private android.content.SharedPreferences preferences() {
        return getContext().getSharedPreferences("bunkish-folder-access", Activity.MODE_PRIVATE);
    }
    private Uri tree() throws IOException {
        if (candidate != null) return candidate;
        String value = preferences().getString("tree", null);
        if (value != null) {
            Uri tree = Uri.parse(value);
            for (UriPermission permission : getContext().getContentResolver().getPersistedUriPermissions()) {
                if (tree.equals(permission.getUri()) && permission.isReadPermission() && permission.isWritePermission()) return tree;
            }
        }
        throw new SecurityException("Select or reconnect your Bunkish storage folder. No private dataset was created.");
    }
    private Uri root() throws IOException {
        Uri tree = tree();
        return DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
    }
    private interface Work { JSObject run() throws Exception; }
    @PluginMethod public void status(PluginCall call) {
        run(call, () -> new JSObject().put("configured", candidate != null || preferences().contains("tree")));
    }
    private void run(PluginCall call, Work work) {
        getBridge().execute(() -> {
            synchronized (this) {
                try { JSObject result = work.run(); if (result != null) call.resolve(result); }
                catch (Exception error) {
                    documents.clear();
                    call.reject(error.getMessage() == null ? "Storage operation failed. Existing data was preserved." : error.getMessage(),
                        error instanceof SecurityException ? "ACCESS_REVOKED" : "STORAGE_ERROR", error);
                }
            }
        });
    }
    @PluginMethod public void read(PluginCall call) {
        run(call, () -> {
            documents.clear();
            JSObject files = new JSObject();
            readChildren(root(), "", files, new int[] { 0, 0 });
            return new JSObject().put("files", files);
        });
    }
    private void readChildren(Uri parent, String prefix, JSObject files, int[] budget) throws Exception {
        try (Cursor cursor = children(parent)) {
            while (cursor.moveToNext()) {
                if (++budget[1] > BackupArchive.MAX_ENTRIES * 4) throw new IOException("Too many storage entries.");
                String name = cursor.getString(1);
                if (name == null || name.contains("/")) throw new IOException("Invalid storage file name.");
                String path = prefix + name;
                BackupArchive.validatePath(path);
                if (documents.containsKey(path)) throw new IOException("Duplicate storage path: " + path);
                Uri uri = DocumentsContract.buildDocumentUriUsingTree(parent, cursor.getString(0));
                documents.put(path, uri);
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(cursor.getString(2))) {
                    if (!path.matches("(semesters|transactions)(/.*)?")) throw new IOException("The selected folder contains unrelated directories. Select a dedicated Bunkish folder.");
                    readChildren(uri, path + "/", files, budget);
                } else {
                    if (!path.endsWith(".json")) throw new IOException("The folder contains an unsupported file: " + path);
                    byte[] bytes = readBytes(uri);
                    budget[0] += bytes.length;
                    // A restore journal can temporarily contain both complete datasets.
                    if (budget[0] > BackupArchive.MAX_TOTAL_BYTES * 4) throw new IOException("Storage folder exceeds the supported size limit.");
                    files.put(path, textOrCorrupt(bytes));
                }
            }
        }
    }
    private Cursor children(Uri parent) throws IOException {
        Cursor cursor = getContext().getContentResolver().query(
            DocumentsContract.buildChildDocumentsUriUsingTree(parent, DocumentsContract.getDocumentId(parent)),
            new String[] { DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE }, null, null, null);
        if (cursor == null) throw new IOException("The storage folder is unavailable. Reconnect it.");
        return cursor;
    }
    private String textOrCorrupt(byte[] bytes) {
        try {
            String text = BackupArchive.text(bytes);
            if (!text.startsWith(CORRUPT_PREFIX)) return text;
        } catch (IOException ignored) { /* Preserve damaged bytes for verified journal recovery. */ }
        return CORRUPT_PREFIX + android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP);
    }
    private byte[] readBytes(Uri uri) throws Exception {
        try (InputStream input = getContext().getContentResolver().openInputStream(uri)) {
            return BackupArchive.read(input, BackupArchive.MAX_FILE_BYTES);
        }
    }
    private Uri document(String path, boolean create) throws Exception {
        BackupArchive.validatePath(path);
        Uri parent = root();
        String accumulated = "";
        String[] parts = path.split("/");
        for (int index = 0; index < parts.length; index++) {
            accumulated += (index == 0 ? "" : "/") + parts[index];
            Uri child = documents.get(accumulated);
            // Cached URIs are only hints. Missing/replaced documents fail closed on use.
            if (child == null) {
                try (Cursor cursor = children(parent)) {
                    while (cursor.moveToNext()) {
                        if (parts[index].equals(cursor.getString(1))) {
                            if (child != null) throw new IOException("Duplicate storage document.");
                            child = DocumentsContract.buildDocumentUriUsingTree(parent, cursor.getString(0));
                        }
                    }
                }
            }
            if (child == null && create) {
                child = DocumentsContract.createDocument(getContext().getContentResolver(), parent,
                    index == parts.length - 1 ? "application/json" : DocumentsContract.Document.MIME_TYPE_DIR, parts[index]);
                if (child == null) throw new IOException("Could not create storage document. Check available space.");
            }
            if (child == null) return null;
            documents.put(accumulated, child);
            parent = child;
        }
        return parent;
    }
    private void write(Uri uri, byte[] bytes) throws Exception {
        try (ParcelFileDescriptor descriptor = getContext().getContentResolver().openFileDescriptor(uri, "rwt")) {
            if (descriptor == null || !OsConstants.S_ISREG(Os.fstat(descriptor.getFileDescriptor()).st_mode)) {
                throw new IOException("This provider cannot provide durable local file storage. Select a local shared folder.");
            }
            try (FileOutputStream output = new ParcelFileDescriptor.AutoCloseOutputStream(descriptor)) {
                output.write(bytes);
                output.flush();
                output.getFD().sync();
            }
        }
        if (!java.util.Arrays.equals(bytes, readBytes(uri))) throw new IOException("Storage write verification failed. Changes are not confirmed saved.");
    }
    private void pruneEmpty(String path) throws Exception {
        Uri uri = document(path, false);
        if (uri == null) return;
        List<String> directories = new ArrayList<>();
        boolean hasFiles = false;
        try (Cursor cursor = children(uri)) {
            while (cursor.moveToNext()) {
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(cursor.getString(2))) directories.add(path + "/" + cursor.getString(1));
                else hasFiles = true;
            }
        }
        for (String child : directories) pruneEmpty(child);
        if (hasFiles) return;
        try (Cursor cursor = children(uri)) { if (cursor.moveToFirst()) return; }
        if (!DocumentsContract.deleteDocument(getContext().getContentResolver(), uri)) throw new IOException("Could not clean up an empty transaction directory.");
        documents.keySet().removeIf(key -> key.equals(path) || key.startsWith(path + "/"));
    }
    @PluginMethod public void apply(PluginCall call) {
        run(call, () -> {
            JSONObject checks = call.getObject("checks", new JSObject());
            for (Iterator<String> keys = checks.keys(); keys.hasNext();) {
                String path = keys.next();
                Uri uri = document(path, false);
                String actual = uri == null ? null : textOrCorrupt(readBytes(uri));
                String expected = checks.isNull(path) ? null : checks.getString(path);
                if (!Objects.equals(actual, expected)) throw new IOException("Storage files changed outside Bunkish. Reconnect before saving.");
            }
            JSONObject writes = call.getObject("writes", new JSObject());
            List<String> paths = new ArrayList<>();
            writes.keys().forEachRemaining(paths::add);
            paths.sort((a, b) -> a.equals("manifest.json") ? 1 : b.equals("manifest.json") ? -1 : a.compareTo(b));
            JSONArray removes = call.getArray("removes", new com.getcapacitor.JSArray());
            java.util.Set<String> emptyCandidates = new java.util.HashSet<>();
            // Remove old domain files before publishing the new manifest.
            for (int index = 0; index < removes.length(); index++) {
                String path = removes.getString(index);
                Uri uri = document(path, false);
                if (uri != null && !DocumentsContract.deleteDocument(getContext().getContentResolver(), uri)) throw new IOException("Could not remove " + path);
                documents.remove(path);
                String[] parts = path.split("/");
                if (parts.length >= 3 && (parts[0].equals("transactions") || parts[0].equals("semesters"))) emptyCandidates.add(parts[0] + "/" + parts[1]);
            }
            for (String path : paths) {
                String text = writes.getString(path);
                byte[] bytes = text.startsWith(CORRUPT_PREFIX)
                    ? android.util.Base64.decode(text.substring(CORRUPT_PREFIX.length()), android.util.Base64.NO_WRAP)
                    : text.getBytes(StandardCharsets.UTF_8);
                if (bytes.length > BackupArchive.MAX_FILE_BYTES) throw new IOException("Storage file exceeds the supported size limit.");
                write(document(path, true), bytes);
            }
            for (String path : emptyCandidates) pruneEmpty(path);
            if (!emptyCandidates.isEmpty()) pruneEmpty("transactions");
            return new JSObject();
        });
    }
    @PluginMethod public void selectFolder(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (pickerOpen) { call.reject("The folder picker is already open."); return; }
            pickerOpen = true;
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
            try { startActivityForResult(call, intent, "folderSelected"); }
            catch (Exception error) { pickerOpen = false; call.reject("Could not open the folder picker.", error); }
        });
    }
    @ActivityCallback private void folderSelected(PluginCall call, ActivityResult result) {
        pickerOpen = false;
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            call.resolve(new JSObject().put("cancelled", true)); return;
        }
        run(call, () -> {
            if ("com.android.externalstorage.documents".equals(data.getData().getAuthority())) {
                StorageLocation.requireSharedDirectory(DocumentsContract.getTreeDocumentId(data.getData()));
            }
            int flags = data.getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            if (flags != (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION)) throw new SecurityException("Read and write folder access are required.");
            if (candidate != null && !candidate.toString().equals(preferences().getString("tree", null))) {
                try { getContext().getContentResolver().releasePersistableUriPermission(candidate, flags); }
                catch (SecurityException ignored) { /* Already revoked. */ }
            }
            candidate = data.getData();
            candidateFlags = flags;
            documents.clear();
            return new JSObject();
        });
    }
    @PluginMethod public void acceptFolder(PluginCall call) {
        run(call, () -> {
            if (candidate != null) {
                getContext().getContentResolver().takePersistableUriPermission(candidate, candidateFlags);
                String previous = preferences().getString("tree", null);
                if (!preferences().edit().putString("tree", candidate.toString()).commit()) throw new IOException("Could not retain the folder reference. Select it again after restarting.");
                if (previous != null && !previous.equals(candidate.toString())) {
                    try { getContext().getContentResolver().releasePersistableUriPermission(Uri.parse(previous),
                        Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION); }
                    catch (SecurityException ignored) { /* Already revoked. */ }
                }
                candidate = null;
            }
            return new JSObject();
        });
    }
    @PluginMethod public void createBackup(PluginCall call) {
        run(call, () -> {
            if (pickerOpen) throw new IOException("A storage picker is already open.");
            JSONObject source = call.getObject("files");
            if (source == null) throw new IOException("No validated backup was supplied.");
            Map<String, String> files = new LinkedHashMap<>();
            for (Iterator<String> keys = source.keys(); keys.hasNext();) { String path = keys.next(); files.put(path, source.getString(path)); }
            File zip = File.createTempFile("bunkish-backup-", ".zip", getContext().getCacheDir());
            try { BackupArchive.writeZip(zip, files); }
            catch (Exception error) { zip.delete(); throw error; }
            call.getData().put("temporaryZip", zip.getName());
            pickerOpen = true;
            getActivity().runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("application/zip");
                intent.putExtra(Intent.EXTRA_TITLE, "Bunkish-backup.zip");
                try { startActivityForResult(call, intent, "backupDestination"); }
                catch (Exception error) { pickerOpen = false; zip.delete(); call.reject("Could not open backup destination.", error); }
            });
            // The Activity callback, not this worker, resolves the call.
            return null;
        });
    }
    @ActivityCallback private void backupDestination(PluginCall call, ActivityResult result) {
        pickerOpen = false;
        if (call == null) return;
        run(call, () -> {
            File temporary = new File(getContext().getCacheDir(), call.getString("temporaryZip", "missing"));
            try {
                Intent data = result.getData();
                if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) return new JSObject().put("cancelled", true);
                Uri destination = data.getData();
                // Archive has already been reopened and checked before showing the picker.
                byte[] bytes;
                try (InputStream input = new java.io.FileInputStream(temporary)) { bytes = BackupArchive.read(input, BackupArchive.MAX_ARCHIVE_BYTES); }
                try (ParcelFileDescriptor descriptor = getContext().getContentResolver().openFileDescriptor(destination, "rwt")) {
                    if (descriptor == null || !OsConstants.S_ISREG(Os.fstat(descriptor.getFileDescriptor()).st_mode)) throw new IOException("The destination cannot confirm durable backup storage. Select a local destination.");
                    try (FileOutputStream output = new ParcelFileDescriptor.AutoCloseOutputStream(descriptor)) {
                        output.write(bytes); output.flush(); output.getFD().sync();
                    }
                }
                try (InputStream input = getContext().getContentResolver().openInputStream(destination)) {
                    if (!java.util.Arrays.equals(bytes, BackupArchive.read(input, BackupArchive.MAX_ARCHIVE_BYTES))) throw new IOException("Backup destination verification failed.");
                }
                return new JSObject();
            } finally { temporary.delete(); }
        });
    }
}
