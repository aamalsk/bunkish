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
    private static class RecoveryConflictException extends IOException {
        RecoveryConflictException(String path) {
            super("Recovery conflict: storage changed outside Bunkish (" + path + "). Recovery stopped. Keep the folder and its transaction files, close other editors, and reconnect before retrying.");
        }
    }
    private static class ActiveFolderUnavailableException extends IOException {
        ActiveFolderUnavailableException(String message) { super(message); }
    }
    private static final String CORRUPT_PREFIX = "\u0000bunkish-invalid-utf8:";
    private Uri candidate;
    private int candidateFlags;
    private String activeConnection = java.util.UUID.randomUUID().toString();
    private String candidateConnection;
    private Uri operationTree;
    private Uri documentTree;
    private boolean connectionUncertain;
    private final java.util.Set<Uri> uncertainFolders = new java.util.HashSet<>();
    private volatile boolean pickerOpen;
    private final Map<String, Uri> documents = new HashMap<>();

    protected android.content.SharedPreferences preferences() {
        return getContext().getSharedPreferences("bunkish-folder-access", Activity.MODE_PRIVATE);
    }
    protected boolean hasFolderPermission(Uri tree) {
        for (UriPermission permission : getContext().getContentResolver().getPersistedUriPermissions()) {
            if (tree.equals(permission.getUri()) && permission.isReadPermission() && permission.isWritePermission()) return true;
        }
        return false;
    }
    protected void retainFolderPermission(Uri tree, int flags) {
        getContext().getContentResolver().takePersistableUriPermission(tree, flags);
    }
    protected void releaseFolderPermission(Uri tree, int flags) {
        getContext().getContentResolver().releasePersistableUriPermission(tree, flags);
    }
    protected boolean persistFolderReference(String tree) { return preferences().edit().putString("tree", tree).commit(); }
    protected void dispatch(Runnable work) { getBridge().execute(work); }
    private String folderLocation(Uri tree) {
        return StorageLocation.displayLocation(tree.getAuthority(), DocumentsContract.getTreeDocumentId(tree));
    }
    private String folderIdentity(Uri tree) {
        String id = DocumentsContract.getTreeDocumentId(tree);
        if ("com.android.externalstorage.documents".equals(tree.getAuthority())) id = id.toLowerCase(java.util.Locale.ROOT);
        return tree.getAuthority() + ":" + id;
    }
    private Uri tree() throws IOException {
        if (operationTree != null) return operationTree;
        String value = preferences().getString("tree", null);
        if (value != null) {
            Uri tree = Uri.parse(value);
            if (hasFolderPermission(tree)) return tree;
        }
        throw new SecurityException("Select or reconnect your Bunkish storage folder. No private dataset was created.");
    }
    private Uri root() throws IOException {
        Uri tree = tree();
        return DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
    }
    private boolean containsDocument(Uri parent, Uri child) throws Exception {
        if (!Objects.equals(parent.getAuthority(), child.getAuthority())) return false;
        String parentId = DocumentsContract.getDocumentId(parent);
        String childId = DocumentsContract.getDocumentId(child);
        if ("com.android.externalstorage.documents".equals(parent.getAuthority())) return StorageLocation.containsDocument(parentId, childId);
        return parentId.equals(childId) || DocumentsContract.isChildDocument(getContext().getContentResolver(), parent, child);
    }
    private interface Work { JSObject run() throws Exception; }
    @PluginMethod public void status(PluginCall call) {
        run(call, () -> {
            String saved = preferences().getString("tree", null);
            return new JSObject().put("configured", saved != null).put("connection", activeConnection)
                .put("folder", saved == null ? null : folderIdentity(Uri.parse(saved)))
                .put("folderLocation", saved == null ? null : folderLocation(Uri.parse(saved))).put("uncertain", connectionUncertain);
        });
    }
    private void useConnection(PluginCall call) throws IOException {
        String token = call.getString("connection");
        operationTree = null;
        if (candidate != null && candidateConnection.equals(token)) operationTree = candidate;
        else {
            if (connectionUncertain) throw new IOException("Confirm a data folder before using dataset data. The saved folder reference could not be confirmed.");
            if (!activeConnection.equals(token)) throw new IOException("The storage connection changed. Reload before continuing.");
        }
        Uri selected = tree();
        if (!selected.equals(documentTree)) { documents.clear(); documentTree = selected; }
    }
    private void run(PluginCall call, Work work) {
        dispatch(() -> {
            synchronized (this) {
                try { JSObject result = work.run(); if (result != null) call.resolve(result); }
                catch (Exception error) {
                    documents.clear();
                    call.reject(error.getMessage() == null ? "Storage operation failed. Existing data was preserved." : error.getMessage(),
                        connectionUncertain ? "CONNECTION_UNCERTAIN" : error instanceof RecoveryConflictException ? "RECOVERY_CONFLICT" : error instanceof ActiveFolderUnavailableException ? "ACTIVE_FOLDER_UNAVAILABLE" : error instanceof SecurityException ? "ACCESS_REVOKED" : "STORAGE_ERROR", error);
                } finally { operationTree = null; }
            }
        });
    }
    @PluginMethod public void read(PluginCall call) {
        run(call, () -> {
            useConnection(call);
            documents.clear();
            JSObject files = new JSObject();
            int[] budget = new int[] { 0, 0 };
            readChildren(root(), "", files, budget);
            return new JSObject().put("files", files).put("entries", budget[1]);
        });
    }
    private void readChildren(Uri parent, String prefix, JSObject files, int[] budget) throws Exception {
        try (Cursor cursor = children(parent)) {
            while (cursor.moveToNext()) {
                if (++budget[1] > BackupArchive.MAX_STORAGE_ENTRIES) throw new IOException("Too many storage entries.");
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
                    if (budget[0] > BackupArchive.MAX_STORAGE_BYTES) throw new IOException("Storage folder exceeds the supported size limit.");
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
    private void write(Uri uri, byte[] bytes, String path, JSONObject recoveryChecks, boolean recovery) throws Exception {
        // Checked writes open without truncation: a provider can change bytes inside
        // openFileDescriptor, after all path-based checks have passed.
        try (ParcelFileDescriptor descriptor = getContext().getContentResolver().openFileDescriptor(uri, recoveryChecks == null ? "rwt" : "rw")) {
            if (descriptor == null || !OsConstants.S_ISREG(Os.fstat(descriptor.getFileDescriptor()).st_mode)) {
                throw new IOException("This provider cannot provide durable local file storage. Select a local shared folder.");
            }
            if (recoveryChecks != null) {
                if (recovery) verifyRecoveryChecks(recoveryChecks);
                java.io.ByteArrayOutputStream observed = new java.io.ByteArrayOutputStream();
                byte[] buffer = new byte[8192];
                int length;
                while ((length = Os.pread(descriptor.getFileDescriptor(), buffer, 0, buffer.length, observed.size())) > 0) {
                    observed.write(buffer, 0, length);
                    if (observed.size() > BackupArchive.MAX_FILE_BYTES) throw new RecoveryConflictException(path);
                }
                String expected = recoveryChecks.isNull(path) ? null : recoveryChecks.getString(path);
                if (!Objects.equals(textOrCorrupt(observed.toByteArray()), expected)) throw new RecoveryConflictException(path);
                // This still cannot exclude a writer after the final read. SAF
                // has no CAS or mandatory lock; never describe this as atomic.
                Os.lseek(descriptor.getFileDescriptor(), 0, OsConstants.SEEK_SET);
                Os.ftruncate(descriptor.getFileDescriptor(), 0);
            }
            try (FileOutputStream output = new ParcelFileDescriptor.AutoCloseOutputStream(descriptor)) {
                output.write(bytes);
                output.flush();
                output.getFD().sync();
            }
        }
        if (!java.util.Arrays.equals(bytes, readBytes(uri))) {
            if (recoveryChecks != null) throw new RecoveryConflictException(path);
            throw new IOException("Storage write verification failed. Changes are not confirmed saved.");
        }
    }
    private void verifyRecoveryChecks(JSONObject checks) throws Exception {
        documents.clear();
        JSObject actual = new JSObject();
        readChildren(root(), "", actual, new int[] { 0, 0 });
        for (Iterator<String> keys = actual.keys(); keys.hasNext();) {
            String path = keys.next();
            if (!checks.has(path)) throw new RecoveryConflictException(path);
        }
        for (Iterator<String> keys = checks.keys(); keys.hasNext();) {
            String path = keys.next();
            String expected = checks.isNull(path) ? null : checks.getString(path);
            if (!Objects.equals(actual.has(path) ? actual.getString(path) : null, expected)) throw new RecoveryConflictException(path);
        }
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
            useConnection(call);
            if (candidate != null && Objects.equals(candidateConnection, call.getString("connection"))) {
                requireIndependentCandidate(candidate);
            }
            JSONObject checks = call.getObject("checks", new JSObject());
            boolean recovery = Boolean.TRUE.equals(call.getBoolean("recovery", false));
            boolean inventory = Boolean.TRUE.equals(call.getBoolean("inventory", false));
            JSONObject inventoryChecks = inventory ? new JSONObject(checks.toString()) : null;
            JSONObject recoveryChecks = recovery ? new JSONObject(checks.toString()) : null;
            if (recovery) verifyRecoveryChecks(recoveryChecks);
            else if (inventory) verifyRecoveryChecks(inventoryChecks);
            else for (Iterator<String> keys = checks.keys(); keys.hasNext();) {
                String path = keys.next();
                Uri uri = document(path, false);
                String actual = uri == null ? null : textOrCorrupt(readBytes(uri));
                String expected = checks.isNull(path) ? null : checks.getString(path);
                if (!Objects.equals(actual, expected)) throw new RecoveryConflictException(path);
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
                if (recovery) verifyRecoveryChecks(recoveryChecks);
                if (inventory) documents.clear();
                Uri uri = document(path, false);
                if (inventory && (!inventoryChecks.has(path) || !Objects.equals(uri == null ? null : textOrCorrupt(readBytes(uri)),
                    inventoryChecks.isNull(path) ? null : inventoryChecks.getString(path)))) throw new RecoveryConflictException(path);
                // SAF deletion is also unconditional. An external write after
                // this check cannot be excluded, including final journal cleanup.
                if (uri != null && !DocumentsContract.deleteDocument(getContext().getContentResolver(), uri)) throw new IOException("Could not remove " + path);
                documents.remove(path);
                if (inventory) inventoryChecks.put(path, JSONObject.NULL);
                if (recovery) { recoveryChecks.put(path, JSONObject.NULL); verifyRecoveryChecks(recoveryChecks); }
                String[] parts = path.split("/");
                if (parts.length >= 3 && (parts[0].equals("transactions") || parts[0].equals("semesters"))) emptyCandidates.add(parts[0] + "/" + parts[1]);
            }
            for (String path : paths) {
                String text = writes.getString(path);
                // Re-enumerate and compare every document before publishing the
                // manifest. URI caches and provider metadata are not integrity checks.
                if (inventory && path.equals("manifest.json")) verifyRecoveryChecks(inventoryChecks);
                if (recovery) {
                    verifyRecoveryChecks(recoveryChecks);
                    if (!recoveryChecks.has(path)) throw new RecoveryConflictException(path);
                    if (text.equals(recoveryChecks.optString(path, null))) continue;
                }
                byte[] bytes = text.startsWith(CORRUPT_PREFIX)
                    ? android.util.Base64.decode(text.substring(CORRUPT_PREFIX.length()), android.util.Base64.NO_WRAP)
                    : text.getBytes(StandardCharsets.UTF_8);
                if (bytes.length > BackupArchive.MAX_FILE_BYTES) throw new IOException("Storage file exceeds the supported size limit.");
                if (inventory) {
                    if (!inventoryChecks.has(path)) throw new RecoveryConflictException(path);
                    documents.clear();
                }
                Uri uri = document(path, true);
                JSONObject writeChecks = recovery ? recoveryChecks : inventoryChecks;
                if (writeChecks != null && writeChecks.isNull(path)) {
                    // Creation publishes an empty file before its first write.
                    // Check it just like an existing document.
                    writeChecks.put(path, "");
                }
                write(uri, bytes, path, writeChecks, recovery);
                if (inventory) inventoryChecks.put(path, text);
                if (recovery) { recoveryChecks.put(path, text); verifyRecoveryChecks(recoveryChecks); }
            }
            for (String path : emptyCandidates) pruneEmpty(path);
            if (!emptyCandidates.isEmpty()) pruneEmpty("transactions");
            if (recovery) verifyRecoveryChecks(recoveryChecks);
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
        run(call, () -> stageFolder(data.getData(), data.getFlags()));
    }
    // A candidate has only temporary authority for validation and explicit setup.
    // Selecting it never changes the active reference or reads the old tree.
    JSObject stageFolder(Uri selectedTree, int grantedFlags) throws Exception {
        if ("com.android.externalstorage.documents".equals(selectedTree.getAuthority())) {
            StorageLocation.requireSharedDirectory(DocumentsContract.getTreeDocumentId(selectedTree));
        }
        int flags = grantedFlags & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        if (flags != (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION)) throw new SecurityException("Read and write folder access are required.");
        if ("com.android.externalstorage.documents".equals(selectedTree.getAuthority())) requireIndependentCandidate(selectedTree);
        if (candidate != null && !connectionUncertain && !candidate.toString().equals(preferences().getString("tree", null))) {
            try { releaseFolderPermission(candidate, candidateFlags); }
            catch (SecurityException ignored) { /* No persisted grant was acquired. */ }
        }
        candidate = selectedTree;
        candidateFlags = flags;
        documents.clear();
        candidateConnection = java.util.UUID.randomUUID().toString();
        return new JSObject().put("connection", candidateConnection).put("folder", folderIdentity(candidate)).put("folderLocation", folderLocation(candidate));
    }
    private void requireSeparateFolders(Uri previous, Uri selected) throws Exception {
        if (!Objects.equals(previous.getAuthority(), selected.getAuthority()) || folderIdentity(previous).equals(folderIdentity(selected))) return;
        Uri previousRoot = DocumentsContract.buildDocumentUriUsingTree(previous, DocumentsContract.getTreeDocumentId(previous));
        Uri selectedRoot = DocumentsContract.buildDocumentUriUsingTree(selected, DocumentsContract.getTreeDocumentId(selected));
        if ("com.android.externalstorage.documents".equals(selected.getAuthority())) {
            if (containsDocument(previousRoot, selectedRoot) || containsDocument(selectedRoot, previousRoot)) throw new IOException("Choose a separate data folder, outside the current Bunkish folder and its parent folders.");
            return;
        }
        // Use the NEW grant to test whether the selected folder contains the old
        // root. The child uses a plain URI, so it requires no revoked tree grant.
        Uri previousDocument = DocumentsContract.buildDocumentUri(previous.getAuthority(), DocumentsContract.getTreeDocumentId(previous));
        if (containsDocument(selectedRoot, previousDocument)) throw new IOException("Choose a separate data folder, outside the current Bunkish folder and its parent folders.");
        if (!hasFolderPermission(previous)) throw new ActiveFolderUnavailableException("This provider cannot verify separate folders after the previous folder permission was lost. Reconnect that folder first, or select a folder from another provider.");
        Uri selectedDocument = DocumentsContract.buildDocumentUri(selected.getAuthority(), DocumentsContract.getTreeDocumentId(selected));
        if (containsDocument(previousRoot, selectedDocument)) throw new IOException("Choose a separate data folder, outside the current Bunkish folder and its parent folders.");
    }
    private void requireIndependentCandidate(Uri selected) throws Exception {
        String previous = preferences().getString("tree", null);
        if (previous != null) requireSeparateFolders(Uri.parse(previous), selected);
        // A failed reference write plus failed rollback may leave either URI
        // durable. Protect both until a new independent reference is confirmed.
        for (Uri tree : uncertainFolders) requireSeparateFolders(tree, selected);
    }
    @PluginMethod public void acceptFolder(PluginCall call) {
        run(call, () -> {
            if (candidate == null) throw new IOException("No selected data folder is awaiting activation.");
            {
                if (!candidateConnection.equals(call.getString("connection"))) throw new IOException("The selected folder changed.");
                requireIndependentCandidate(candidate);
                useConnection(call);
                documents.clear();
                JSObject actual = new JSObject();
                readChildren(root(), "", actual, new int[] { 0, 0 });
                JSONObject expected = call.getObject("files");
                if (expected == null || expected.length() != actual.length()) throw new IOException("The selected dataset changed during validation.");
                for (Iterator<String> keys = actual.keys(); keys.hasNext();) {
                    String path = keys.next();
                    if (!Objects.equals(actual.getString(path), expected.optString(path, null))) throw new IOException("The selected dataset changed during validation.");
                }
                retainFolderPermission(candidate, candidateFlags);
                String previous = preferences().getString("tree", null);
                if (!persistFolderReference(candidate.toString())) {
                    // SharedPreferences changes memory even if disk persistence fails.
                    // Restore the previous reference before reporting a failed switch.
                    connectionUncertain = !persistFolderReference(previous);
                    if (connectionUncertain) {
                        if (previous != null) uncertainFolders.add(Uri.parse(previous));
                        uncertainFolders.add(candidate);
                    }
                    throw new IOException(connectionUncertain
                        ? "Confirm a data folder before continuing. The saved folder reference could not be confirmed."
                        : "Could not retain the folder reference. The previous connection was kept.");
                }
                activeConnection = candidateConnection;
                connectionUncertain = false;
                uncertainFolders.clear();
                if (previous != null && !previous.equals(candidate.toString())) {
                    try { releaseFolderPermission(Uri.parse(previous),
                        Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION); }
                    catch (SecurityException ignored) { /* Already revoked. */ }
                }
                candidate = null;
                candidateConnection = null;
            }
            return new JSObject();
        });
    }
    @PluginMethod public void discardFolder(PluginCall call) {
        run(call, () -> {
            if (candidate != null && Objects.equals(candidateConnection, call.getString("connection"))) {
                if (!connectionUncertain && !candidate.toString().equals(preferences().getString("tree", null))) {
                    try { releaseFolderPermission(candidate, candidateFlags); }
                    catch (SecurityException ignored) { /* No persisted grant was acquired. */ }
                }
                candidate = null;
                candidateConnection = null;
                documents.clear();
            }
            return new JSObject();
        });
    }
    @PluginMethod public void createBackup(PluginCall call) {
        run(call, () -> {
            useConnection(call);
            if (pickerOpen) throw new IOException("A storage picker is already open.");
            JSONObject source = call.getObject("files");
            if (source == null) throw new IOException("No validated backup was supplied.");
            Map<String, String> files = new LinkedHashMap<>();
            for (Iterator<String> keys = source.keys(); keys.hasNext();) {
                String path = keys.next();
                String text = source.getString(path);
                if (text.startsWith(CORRUPT_PREFIX)) throw new IOException("Damaged UTF-8 cannot be exported as a verified JSON backup. Preserve the folder with a file manager before recovery.");
                files.put(path, text);
            }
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
                useConnection(call);
                Uri destination = data.getData();
                if (containsDocument(root(), destination)) {
                    // ACTION_CREATE_DOCUMENT has already created an empty file.
                    // Remove only that empty ZIP, never a dataset document.
                    boolean removed = false;
                    try (Cursor cursor = getContext().getContentResolver().query(destination,
                        new String[] { DocumentsContract.Document.COLUMN_DISPLAY_NAME }, null, null, null)) {
                        if (cursor != null && cursor.moveToFirst() && cursor.getString(0).endsWith(".zip")) {
                            try (InputStream input = getContext().getContentResolver().openInputStream(destination)) {
                                if (input != null && input.read() == -1) removed = DocumentsContract.deleteDocument(getContext().getContentResolver(), destination);
                            }
                        }
                    }
                    if (!removed) throw new IOException("Save the backup outside the active Bunkish data folder. Android may have created an empty ZIP there; remove that new empty file before continuing.");
                    throw new IOException("Save the backup outside the active Bunkish data folder.");
                }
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
                return new JSObject().put("verified", true);
            } finally { temporary.delete(); }
        });
    }
}
