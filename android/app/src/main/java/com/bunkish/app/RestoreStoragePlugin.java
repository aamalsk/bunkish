package com.bunkish.app;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import androidx.activity.result.ActivityResult;
import androidx.appcompat.app.AlertDialog;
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
import java.util.HashSet;
import java.util.Set;

/** One-shot, read-only backup selection through Android's Storage Access Framework. */
@CapacitorPlugin(name = "RestoreStorage")
public class RestoreStoragePlugin extends Plugin {
    private volatile boolean pickerOpen;

    @PluginMethod
    public void selectBackup(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (pickerOpen) {
                call.reject("The backup picker is already open.", "PICKER_OPEN");
                return;
            }
            pickerOpen = true;
            // SAF has separate actions for directories and documents, not a combined picker.
            new AlertDialog.Builder(getActivity()).setTitle("Restore from folder or ZIP file")
                .setItems(new String[] { "Folder", "ZIP file" }, (dialog, choice) -> launchPicker(call, choice == 0))
                .setOnCancelListener(dialog -> cancel(call)).show();
        });
    }

    private void launchPicker(PluginCall call, boolean folder) {
        call.getData().put("folder", folder);
        Intent intent = new Intent(folder ? Intent.ACTION_OPEN_DOCUMENT_TREE : Intent.ACTION_OPEN_DOCUMENT);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        if (!folder) {
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("application/zip");
            intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[] { "application/zip", "application/x-zip-compressed", "application/x-zip", "application/octet-stream" });
        }
        try { startActivityForResult(call, intent, "backupSelected"); }
        catch (Exception error) {
            pickerOpen = false;
            call.reject("Android could not open the backup picker. Try again.", "PICKER_UNAVAILABLE", error);
        }
    }

    private void cancel(PluginCall call) {
        pickerOpen = false;
        JSObject response = new JSObject();
        response.put("cancelled", true);
        call.resolve(response);
    }

    @ActivityCallback
    private void backupSelected(PluginCall call, ActivityResult result) {
        if (call == null) { pickerOpen = false; return; }
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            cancel(call);
            return;
        }
        Uri selected = data.getData();
        // Extraction and provider I/O must not block the UI thread.
        getBridge().execute(() -> {
            try {
                JSObject files;
                if (Boolean.TRUE.equals(call.getBoolean("folder"))) {
                    Uri folder = DocumentsContract.buildDocumentUriUsingTree(selected, DocumentsContract.getTreeDocumentId(selected));
                    files = new JSObject();
                    readChildren(folder, "", files, new Budget());
                } else {
                    files = readZip(selected);
                }
                JSObject response = new JSObject();
                response.put("files", files);
                call.resolve(response);
            } catch (Exception error) {
                call.reject("The backup is invalid, corrupted or unreadable. " + error.getMessage(), "INVALID_BACKUP", error);
            } finally { pickerOpen = false; }
        });
    }

    private JSObject readZip(Uri uri) throws Exception {
        File temporary = File.createTempFile("restore-", ".zip", getContext().getCacheDir());
        try {
            // Copy only the compressed input to private cache. Extraction stays in memory.
            try (InputStream input = getContext().getContentResolver().openInputStream(uri);
                 FileOutputStream output = new FileOutputStream(temporary)) {
                if (input == null) throw new IOException("The ZIP could not be opened.");
                byte[] buffer = new byte[8192];
                int total = 0;
                int count;
                while ((count = input.read(buffer)) != -1) {
                    total += count;
                    if (total > BackupArchive.MAX_ARCHIVE_BYTES) throw new IOException("The ZIP file is too large.");
                    output.write(buffer, 0, count);
                }
            }
            JSObject files = new JSObject();
            for (java.util.Map.Entry<String, String> entry : BackupArchive.readZip(temporary).entrySet()) {
                files.put(entry.getKey(), entry.getValue());
            }
            return files;
        } finally {
            if (!temporary.delete()) temporary.deleteOnExit();
        }
    }

    private static final class Budget {
        int bytes;
        int entries;
        int files;
        final Set<String> paths = new HashSet<>();
    }

    private void readChildren(Uri parent, String prefix, JSObject files, Budget budget) throws Exception {
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(parent, DocumentsContract.getDocumentId(parent));
        try (Cursor cursor = getContext().getContentResolver().query(children,
            new String[] { DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE }, null, null, null)) {
            if (cursor == null) throw new IOException("The selected folder could not be read.");
            while (cursor.moveToNext()) {
                if (++budget.entries > BackupArchive.MAX_TREE_ENTRIES) throw new IOException("The backup contains too many entries.");
                String name = cursor.getString(1);
                // Provider display names must be individual path components.
                if (name == null || name.contains("/")) throw new IOException("Invalid backup file name.");
                String path = prefix + name;
                BackupArchive.validatePath(path);
                if (!budget.paths.add(path)) throw new IOException("The backup contains duplicate paths.");
                Uri document = DocumentsContract.buildDocumentUriUsingTree(parent, cursor.getString(0));
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(cursor.getString(2))) {
                    readChildren(document, path + "/", files, budget);
                } else {
                    if (++budget.files > BackupArchive.MAX_ENTRIES) throw new IOException("The backup contains too many files.");
                    if (!path.endsWith(".json")) throw new IOException("The backup contains an unsupported file: " + path);
                    byte[] bytes;
                    try (InputStream input = getContext().getContentResolver().openInputStream(document)) {
                        bytes = BackupArchive.read(input, Math.min(BackupArchive.MAX_FILE_BYTES, BackupArchive.MAX_TOTAL_BYTES - budget.bytes));
                    }
                    budget.bytes += bytes.length;
                    files.put(path, BackupArchive.text(bytes));
                }
            }
        }
    }
}
