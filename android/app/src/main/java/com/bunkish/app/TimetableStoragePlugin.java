package com.bunkish.app;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.DocumentsContract;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import org.json.JSONException;
import org.json.JSONObject;

/** User-authorized, persistent access to a selected folder through Android SAF. */
@CapacitorPlugin(name = "TimetableStorage")
public class TimetableStoragePlugin extends Plugin {
    private static final String AUTHORITY = "com.android.externalstorage.documents";
    private static final int MAX_BYTES = 1024 * 1024;
    private boolean pickerOpen;

    private SharedPreferences preferences() {
        return getContext().getSharedPreferences("bunkish-storage", Activity.MODE_PRIVATE);
    }

    private String storageId(PluginCall call) {
        String id = call.getString("semesterId");
        if (id != null && !id.matches("[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}")) {
            throw new IllegalArgumentException("Invalid semester identifier.");
        }
        return id;
    }

    private String preferenceKey(String key, String id) {
        return id == null ? key : key + "-" + id;
    }

    private String fileName(String id, String suffix) {
        return "timetable" + (id == null ? "" : "-" + id) + suffix + ".json";
    }

    @PluginMethod
    public void capabilities(PluginCall call) {
        JSObject response = new JSObject();
        response.put("semesters", true);
        call.resolve(response);
    }

    @PluginMethod
    public void read(PluginCall call) {
        try {
            call.resolve(readResult(storageId(call)));
        } catch (Exception error) {
            reject(call, error);
        }
    }

    @PluginMethod
    public void requestDirectory(PluginCall call) {
        if (pickerOpen) {
            call.reject("The folder picker is already open.", "PICKER_OPEN");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI,
                DocumentsContract.buildDocumentUri(AUTHORITY, "primary:Documents"));
        }
        try {
            pickerOpen = true;
            startActivityForResult(call, intent, "directorySelected");
        } catch (Exception error) {
            pickerOpen = false;
            call.reject("Android could not open the folder picker. Try again.", "PICKER_UNAVAILABLE", error);
        }
    }

    @ActivityCallback
    private void directorySelected(PluginCall call, ActivityResult result) {
        pickerOpen = false;
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            call.reject("Folder access was not granted. Your timetable has not been changed.", "ACCESS_DENIED");
            return;
        }
        Uri tree = data.getData();
        try {
            String documentId = DocumentsContract.getTreeDocumentId(tree);
            int flags = data.getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            int required = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
            if ((flags & required) != required) throw new SecurityException("Read and write access are required.");
            getContext().getContentResolver().takePersistableUriPermission(tree, flags);
            Uri folder = DocumentsContract.buildDocumentUriUsingTree(tree, documentId);
            if (folder == null || !isDirectory(folder)) throw new IOException("Could not open the selected storage folder.");
            // This picker is now an import operation. Do not replace the old migration
            // reference before JS validation and the local database commit succeed.
            call.resolve(readResult(storageId(call), folder));
        } catch (Exception error) {
            reject(call, error);
        }
    }

    @PluginMethod
    public void write(PluginCall call) {
        call.reject("Legacy timetable files are read-only. Save through the local database and portable snapshots.", "LEGACY_READ_ONLY");
    }

    @PluginMethod
    public void remove(PluginCall call) {
        call.reject("Legacy timetable files are retained for recovery.", "LEGACY_READ_ONLY");
    }

    private JSObject readResult(String id) throws Exception {
        return readResult(id, authorizedFolder(id));
    }

    private JSObject readResult(String id, Uri folder) throws Exception {
        JSObject response = new JSObject();
        response.put("connected", folder != null);
        response.put("needsAccess", folder == null && preferences().contains(preferenceKey("tree", id)));
        response.put("location", folder != null ? folder.toString() : JSONObject.NULL);
        if (folder == null) return response;
        Exception lastError = null;
        boolean found = false;
        for (String suffix : new String[] { "", ".backup", ".pending" }) {
            Uri candidate = findChild(folder, fileName(id, suffix));
            if (candidate == null) continue;
            found = true;
            try {
                String json = readText(candidate);
                validateJson(json);
                // Supply all readable candidates for full JS model validation before migration.
                response.put(suffix.isEmpty() ? "json" : suffix.equals(".backup") ? "backupJson" : "pendingJson", json);
            } catch (IOException | JSONException error) { lastError = error; }
        }
        if (found && !response.has("json") && !response.has("backupJson") && !response.has("pendingJson")) throw lastError;
        return response;
    }

    private Uri authorizedFolder(String id) throws Exception {
        String treeValue = preferences().getString(preferenceKey("tree", id), null);
        String folderValue = preferences().getString(preferenceKey("folder", id), null);
        if (treeValue == null || folderValue == null) return null;
        Uri tree = Uri.parse(treeValue);
        for (UriPermission permission : getContext().getContentResolver().getPersistedUriPermissions()) {
            if (tree.equals(permission.getUri()) && permission.isReadPermission() && permission.isWritePermission()) {
                Uri folder = Uri.parse(folderValue);
                if (!isDirectory(folder)) throw new IOException("Your storage folder is unavailable. Reconnect the folder.");
                return folder;
            }
        }
        return null;
    }

    private boolean isDirectory(Uri document) throws IOException {
        try (Cursor cursor = getContext().getContentResolver().query(document,
            new String[] { DocumentsContract.Document.COLUMN_MIME_TYPE }, null, null, null)) {
            return cursor != null && cursor.moveToFirst()
                && DocumentsContract.Document.MIME_TYPE_DIR.equals(cursor.getString(0));
        }
    }

    private Uri findChild(Uri parent, String name) throws IOException {
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(parent, DocumentsContract.getDocumentId(parent));
        try (Cursor cursor = getContext().getContentResolver().query(children,
            new String[] { DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME },
            null, null, null)) {
            if (cursor == null) throw new IOException("The selected folder could not be read.");
            while (cursor.moveToNext()) {
                if (name.equals(cursor.getString(1))) {
                    return DocumentsContract.buildDocumentUriUsingTree(parent, cursor.getString(0));
                }
            }
        }
        return null;
    }

    private String readText(Uri file) throws IOException {
        try (InputStream input = getContext().getContentResolver().openInputStream(file);
             ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            if (input == null) throw new IOException("Could not read the timetable file.");
            byte[] buffer = new byte[4096];
            int count;
            while ((count = input.read(buffer)) != -1) {
                if (output.size() + count > MAX_BYTES) throw new IOException("The timetable file is too large.");
                output.write(buffer, 0, count);
            }
            return output.toString(StandardCharsets.UTF_8.name());
        }
    }

    private void validateJson(String json) throws JSONException, IOException {
        if (json == null || json.getBytes(StandardCharsets.UTF_8).length > MAX_BYTES) {
            throw new IOException("The timetable file is empty or too large.");
        }
        JSONObject data = new JSONObject(json);
        if (data.optInt("schemaVersion") != 1 || data.optJSONArray("subjects") == null || data.optJSONObject("days") == null) {
            throw new JSONException("Unsupported timetable format. The existing file was preserved.");
        }
    }

    private void reject(PluginCall call, Exception error) {
        String code = error instanceof SecurityException ? "ACCESS_REVOKED"
            : error instanceof JSONException ? "INVALID_DATA" : "STORAGE_ERROR";
        call.reject(error.getMessage() != null ? error.getMessage() : "Could not access the timetable folder.", code, error);
    }
}
