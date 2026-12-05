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
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import org.json.JSONException;
import org.json.JSONObject;

/** Portable Bunkish data folder backed by Android's Storage Access Framework. */
@CapacitorPlugin(name = "PortableStorage")
public class PortableStoragePlugin extends Plugin {
    private static final String AUTHORITY = "com.android.externalstorage.documents";
    private static final int MAX_BYTES = 8 * 1024 * 1024;
    private boolean pickerOpen;

    private SharedPreferences preferences() {
        return getContext().getSharedPreferences("bunkish-storage", Activity.MODE_PRIVATE);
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
            call.reject("Folder access was not granted. Your data was not changed.", "ACCESS_DENIED");
            return;
        }
        Uri tree = data.getData();
        try {
            int flags = data.getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            int required = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
            if ((flags & required) != required) throw new SecurityException("Read and write access are required.");
            getContext().getContentResolver().takePersistableUriPermission(tree, flags);
            String documentId = DocumentsContract.getTreeDocumentId(tree);
            Uri folder = DocumentsContract.buildDocumentUriUsingTree(tree, documentId);
            if (folder == null || !isDirectory(folder)) throw new IOException("Could not open the selected storage folder.");
            if (!preferences().edit().putString("portable-tree", tree.toString()).putString("portable-folder", folder.toString()).commit()) {
                throw new IOException("Could not remember the storage folder.");
            }
            call.resolve(readDirectory());
        } catch (Exception error) {
            reject(call, error);
        }
    }

    @PluginMethod
    public void readDirectory(PluginCall call) {
        try {
            call.resolve(readDirectory());
        } catch (Exception error) {
            reject(call, error);
        }
    }

    private JSObject readDirectory() throws Exception {
        JSObject response = new JSObject();
        Uri folder = authorizedFolder();
        response.put("connected", folder != null);
        response.put("location", folder != null ? folder.toString() : JSONObject.NULL);
        JSObject files = new JSObject();
        if (folder != null) readChildren(folder, "", files);
        response.put("files", files);
        return response;
    }

    @PluginMethod
    public void writeDirectory(PluginCall call) {
        try {
            JSObject files = call.getObject("files");
            if (files == null) throw new IllegalArgumentException("No storage files were supplied.");
            Uri folder = authorizedFolder();
            if (folder == null) throw new SecurityException("Select a storage folder first.");
            Iterator<String> paths = files.keys();
            while (paths.hasNext()) {
                String path = paths.next();
                if (!path.matches("[A-Za-z0-9_./-]+\\.json") || path.contains("..")) {
                    throw new IllegalArgumentException("Invalid storage file path.");
                }
                String content = files.getString(path);
                if (content == null) throw new IllegalArgumentException("Invalid storage file content.");
                writeFile(folder, path, content);
            }
            call.resolve();
        } catch (Exception error) {
            reject(call, error);
        }
    }

    private void writeFile(Uri root, String path, String content) throws IOException {
        String[] parts = path.split("/");
        Uri parent = root;
        for (int index = 0; index < parts.length - 1; index++) {
            Uri child = findChild(parent, parts[index]);
            if (child == null) {
                child = DocumentsContract.createDocument(getContext().getContentResolver(), parent, DocumentsContract.Document.MIME_TYPE_DIR, parts[index]);
                if (child == null) throw new IOException("Could not create directory " + parts[index] + ".");
            }
            parent = child;
        }
        Uri target = findChild(parent, parts[parts.length - 1]);
        if (target == null) {
            target = DocumentsContract.createDocument(getContext().getContentResolver(), parent, "application/json", parts[parts.length - 1]);
            if (target == null) throw new IOException("Could not create " + path + ".");
        }
        try (OutputStream output = getContext().getContentResolver().openOutputStream(target, "wt")) {
            if (output == null) throw new IOException("Could not write " + path + ".");
            output.write(content.getBytes(StandardCharsets.UTF_8));
            output.flush();
        }
        if (!content.equals(readText(target))) throw new IOException("Could not verify " + path + ".");
    }

    private void readChildren(Uri parent, String prefix, JSObject files) throws Exception {
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(parent, DocumentsContract.getDocumentId(parent));
        try (Cursor cursor = getContext().getContentResolver().query(children,
            new String[] { DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE }, null, null, null)) {
            if (cursor == null) throw new IOException("The selected folder could not be read.");
            while (cursor.moveToNext()) {
                String name = cursor.getString(1);
                String mime = cursor.getString(2);
                String path = prefix.isEmpty() ? name : prefix + "/" + name;
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) readChildren(DocumentsContract.buildDocumentUriUsingTree(parent, cursor.getString(0)), path, files);
                else if (name.endsWith(".json")) files.put(path, readText(DocumentsContract.buildDocumentUriUsingTree(parent, cursor.getString(0))));
            }
        }
    }

    private Uri authorizedFolder() throws Exception {
        String treeValue = preferences().getString("portable-tree", null);
        String folderValue = preferences().getString("portable-folder", null);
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
            return cursor != null && cursor.moveToFirst() && DocumentsContract.Document.MIME_TYPE_DIR.equals(cursor.getString(0));
        }
    }

    private Uri findChild(Uri parent, String name) throws IOException {
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(parent, DocumentsContract.getDocumentId(parent));
        try (Cursor cursor = getContext().getContentResolver().query(children,
            new String[] { DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME }, null, null, null)) {
            if (cursor == null) throw new IOException("The selected folder could not be read.");
            while (cursor.moveToNext()) {
                if (name.equals(cursor.getString(1))) return DocumentsContract.buildDocumentUriUsingTree(parent, cursor.getString(0));
            }
        }
        return null;
    }

    private String readText(Uri file) throws IOException {
        try (InputStream input = getContext().getContentResolver().openInputStream(file);
             ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            if (input == null) throw new IOException("Could not read a storage file.");
            byte[] buffer = new byte[4096];
            int count;
            while ((count = input.read(buffer)) != -1) {
                if (output.size() + count > MAX_BYTES) throw new IOException("A storage file is too large.");
                output.write(buffer, 0, count);
            }
            return output.toString(StandardCharsets.UTF_8.name());
        }
    }

    private void reject(PluginCall call, Exception error) {
        String code = error instanceof SecurityException ? "ACCESS_REVOKED" : error instanceof JSONException ? "INVALID_DATA" : "STORAGE_ERROR";
        call.reject(error.getMessage() != null ? error.getMessage() : "Could not access the storage folder.", code, error);
    }
}
