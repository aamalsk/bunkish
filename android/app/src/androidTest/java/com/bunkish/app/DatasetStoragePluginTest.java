package com.bunkish.app;

import static org.junit.Assert.*;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ProviderInfo;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.DocumentsContract;
import androidx.activity.result.ActivityResult;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.io.File;
import java.lang.reflect.Method;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Executes production plugin routing/activation and real SAF I/O/grants.
 * Only bridge dispatch/replies and injected persistence failures are doubled. */
@RunWith(AndroidJUnit4.class)
public class DatasetStoragePluginTest {
    private static final int RW = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
    private static final String AUTHORITY = "com.bunkish.app.test.switching";
    private Context context;
    private SharedPreferences preferences;
    private String run;
    private Native plugin;

    private class Native extends DatasetStoragePlugin {
        int failPersistence;
        @Override public Context getContext() { return context; }
        @Override protected SharedPreferences preferences() { return preferences; }
        @Override protected void dispatch(Runnable work) { work.run(); }
        @Override protected boolean persistFolderReference(String tree) {
            boolean saved = super.persistFolderReference(tree);
            if (failPersistence > 0) { failPersistence--; return false; }
            return saved;
        }
    }
    private static class Call extends PluginCall {
        JSObject result;
        String failure;
        Call(JSObject input) { super(null, "DatasetStorage", "test", "test", input); }
        @Override public void resolve(JSObject output) { result = output; }
        @Override public void reject(String message, String code, Exception error) { failure = code + ": " + message; }
        Call success() { assertNull(failure); assertNotNull(result); return this; }
    }
    @Before public void setup() {
        context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        run = "run-" + UUID.randomUUID();
        preferences = context.getSharedPreferences(run, Context.MODE_PRIVATE);
        plugin = new Native();
    }
    private Uri provider(String authority, String method, String id) {
        Bundle args = new Bundle(); args.putString("authority", authority); args.putString("id", id);
        Bundle reply = context.getContentResolver().call(Uri.parse("content://" + AUTHORITY + ".fixtures"), method, null, args);
        assertNotNull("Fixture controller returned no result", reply);
        return reply.getParcelable("tree");
    }
    private Uri folder(String name) { return provider(AUTHORITY, "fixture", run + "/" + name); }
    private String stage(Uri folder) throws Exception { return plugin.stageFolder(folder, RW).getString("connection"); }
    private JSONObject files(String token) throws Exception {
        Call call = new Call(new JSObject().put("connection", token)); plugin.read(call);
        return call.success().result.getJSONObject("files");
    }
    private Call activate(String token, JSONObject files) {
        Call call = new Call(new JSObject().put("connection", token).put("files", files)); plugin.acceptFolder(call); return call;
    }
    private String activeToken() throws Exception {
        Call call = new Call(new JSObject()); plugin.status(call); return call.success().result.getString("connection");
    }
    @Test public void locationMetadataTracksTheDurableFolderRatherThanAnUnacceptedSelection() throws Exception {
        Uri a = folder("A"), b = folder("B");
        JSObject selected = plugin.stageFolder(a, RW);
        String locationA = StorageLocation.displayLocation(a.getAuthority(), DocumentsContract.getTreeDocumentId(a));
        assertEquals(locationA, selected.getString("folderLocation"));
        String tokenA = selected.getString("connection");
        activate(tokenA, files(tokenA)).success();
        stage(b);
        Call status = new Call(new JSObject()); plugin.status(status);
        assertEquals(locationA, status.success().result.getString("folderLocation"));
    }

    private Call apply(String token, String before, String after) {
        Call call = new Call(new JSObject().put("connection", token).put("checks", new JSObject().put("app-settings.json", before))
            .put("writes", new JSObject().put("app-settings.json", after)));
        plugin.apply(call); return call;
    }
    private JSObject restoreFiles(Uri tree) throws Exception {
        RestoreStoragePlugin restore = new RestoreStoragePlugin() {
            @Override public Context getContext() { return context; }
        };
        Class<?> budget = Class.forName("com.bunkish.app.RestoreStoragePlugin$Budget");
        java.lang.reflect.Constructor<?> constructor = budget.getDeclaredConstructor();
        constructor.setAccessible(true);
        Method read = RestoreStoragePlugin.class.getDeclaredMethod("readChildren", Uri.class, String.class, JSObject.class, budget);
        read.setAccessible(true);
        JSObject result = new JSObject();
        read.invoke(restore, DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree)),
            "", result, constructor.newInstance());
        return result;
    }
    @Test public void maximumFileTreeImportsAndStagedRestoreJournalsRemainReadable() throws Exception {
        // Native boundary fixture only: JSON contents are not a portable model.
        Uri tree = folder("A"); String token = stage(tree); activate(token, files(token)).success();
        JSObject active = new JSObject().put("semesters/index.json", "{}");
        JSObject replacement = new JSObject().put("manifest.json", "{}").put("app-settings.json", "{}").put("semesters/index.json", "{}");
        for (int index = 0; index < BackupArchive.MAX_ENTRIES - 3; index++) {
            active.put("semesters/" + UUID.randomUUID() + "/subject-settings.json", "{}");
            replacement.put("semesters/" + UUID.randomUUID() + "/subject-settings.json", "{}");
        }
        Call create = new Call(new JSObject().put("connection", token).put("writes", active));
        plugin.apply(create); create.success();
        JSONObject original = files(token);
        assertEquals(BackupArchive.MAX_ENTRIES, original.length());
        JSObject imported = restoreFiles(tree);
        assertEquals(original.length(), imported.length());
        for (java.util.Iterator<String> keys = original.keys(); keys.hasNext();) {
            String path = keys.next(); assertEquals(original.getString(path), imported.getString(path));
        }
        Uri root = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
        Uri extra = DocumentsContract.createDocument(context.getContentResolver(), root, "application/json", "extra.json");
        try {
            java.lang.reflect.InvocationTargetException error = assertThrows(java.lang.reflect.InvocationTargetException.class, () -> restoreFiles(tree));
            assertTrue(error.getCause().getMessage().contains("too many files"));
        } finally { DocumentsContract.deleteDocument(context.getContentResolver(), extra); }
        String prefix = "transactions/" + UUID.randomUUID() + "/";
        JSObject journal = new JSObject().put(prefix + "plan.json", "{}").put(prefix + "prepared.json", "{}");
        for (java.util.Iterator<String> keys = original.keys(); keys.hasNext();) {
            String path = keys.next(); journal.put(prefix + "before/" + path, original.getString(path));
        }
        for (java.util.Iterator<String> keys = replacement.keys(); keys.hasNext();) {
            String path = keys.next(); journal.put(prefix + "after/" + path, replacement.getString(path));
        }
        Call stage = new Call(new JSObject().put("connection", token).put("writes", journal));
        plugin.apply(stage); stage.success();
        for (int attempt = 0; attempt < 2; attempt++) {
            Call read = new Call(new JSObject().put("connection", token)); plugin.read(read); read.success();
            assertTrue(read.result.getInt("entries") > BackupArchive.MAX_ENTRIES * 4);
            assertEquals(BackupArchive.MAX_ENTRIES * 3 + 2, read.result.getJSONObject("files").length());
        }
    }
    private void editOnWrite(String onWrite, String target) {
        Bundle args = new Bundle();
        args.putString("authority", AUTHORITY); args.putString("id", run + "/A");
        args.putString("onWrite", onWrite); args.putString("target", target);
        args.putString("text", "{\"external\":true}\n");
        context.getContentResolver().call(Uri.parse("content://" + AUTHORITY + ".fixtures"), "arm-write-edit", null, args);
    }
    @Test public void recoveryRejectsEditsInsideProviderOpenWithoutTruncatingThem() throws Exception {
        Uri a = folder("A"); String token = stage(a); JSONObject original = files(token);
        activate(token, original).success();
        editOnWrite("app-settings.json", "app-settings.json");
        for (int attempt = 0; attempt < 2; attempt++) {
            Call call = new Call(new JSObject().put("connection", token).put("recovery", true).put("checks", original)
                .put("writes", new JSObject().put("app-settings.json", "{\"rolledBack\":true}\n")));
            plugin.apply(call);
            assertNotNull("Recovery must reject the external edit", call.failure);
            assertTrue(call.failure, call.failure.contains("RECOVERY_CONFLICT"));
            assertEquals("{\"external\":true}\n", files(token).getString("app-settings.json"));
            assertEquals(original.getString("manifest.json"), files(token).getString("manifest.json"));
        }
    }
    @Test public void recoveryRechecksManifestWhenOpeningADomainFile() throws Exception {
        Uri a = folder("A"); String token = stage(a); JSONObject original = files(token);
        activate(token, original).success();
        editOnWrite("app-settings.json", "manifest.json");
        Call call = new Call(new JSObject().put("connection", token).put("recovery", true).put("checks", original)
            .put("writes", new JSObject().put("app-settings.json", "{\"rolledBack\":true}\n").put("manifest.json", "{}\n")));
        plugin.apply(call);
        assertNotNull(call.failure);
        assertTrue(call.failure, call.failure.contains("RECOVERY_CONFLICT"));
        assertEquals("{\"external\":true}\n", files(token).getString("manifest.json"));
        assertEquals(original.getString("app-settings.json"), files(token).getString("app-settings.json"));
    }
    @Test public void recoveryWithUnchangedSnapshotWritesAndCanBeRepeated() throws Exception {
        Uri a = folder("A"); String token = stage(a); JSONObject original = files(token);
        activate(token, original).success();
        for (int attempt = 0; attempt < 2; attempt++) {
            Call call = new Call(new JSObject().put("connection", token).put("recovery", true).put("checks", files(token))
                .put("writes", new JSObject().put("app-settings.json", "{\"rolledBack\":true}\n")));
            plugin.apply(call); call.success();
            assertEquals("{\"rolledBack\":true}\n", files(token).getString("app-settings.json"));
            assertEquals(original.getString("manifest.json"), files(token).getString("manifest.json"));
        }
    }
    @After public void cleanup() {
        RuntimeException failure = null;
        for (String authority : new String[] { AUTHORITY, AUTHORITY + ".other" }) {
            try { provider(authority, "cleanup", run); }
            catch (RuntimeException error) {
                if (failure == null) failure = error; else failure.addSuppressed(error);
            }
        }
        context.deleteSharedPreferences(run);
        // Owner-side cleanup revokes temporary AND persisted grants, including
        // abandoned candidates. A failed cleanup must not silently contaminate later runs.
        if (failure != null) throw failure;
        for (android.content.UriPermission permission : context.getContentResolver().getPersistedUriPermissions()) {
            if ((AUTHORITY.equals(permission.getUri().getAuthority()) || (AUTHORITY + ".other").equals(permission.getUri().getAuthority()))
                && DocumentsContract.getTreeDocumentId(permission.getUri()).startsWith(run + "/")) {
                fail("Fixture permission survived cleanup: " + permission.getUri());
            }
        }
    }
    @Test public void fixtureTreesRequireExplicitOwnerGrantsAndSupportPersistenceAndRevocation() throws Exception {
        ProviderInfo info = context.getPackageManager().resolveContentProvider(AUTHORITY, 0);
        assertNotNull(info);
        assertNotEquals(android.os.Process.myUid(), info.applicationInfo.uid);
        assertEquals("android.permission.MANAGE_DOCUMENTS", info.readPermission);
        assertEquals("android.permission.MANAGE_DOCUMENTS", info.writePermission);
        assertTrue(info.grantUriPermissions);
        Uri tree = provider(AUTHORITY, "prepare", run + "/ungranted");
        Uri root = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
        assertThrows(SecurityException.class, () -> context.getContentResolver().query(root, null, null, null, null));
        assertThrows(SecurityException.class, () -> context.getContentResolver().takePersistableUriPermission(tree, RW));
        provider(AUTHORITY, "grant", run + "/ungranted");
        assertFalse(plugin.hasFolderPermission(tree));
        String token = stage(tree);
        assertFalse(plugin.hasFolderPermission(tree));
        activate(token, files(token)).success();
        assertTrue(plugin.hasFolderPermission(tree));
        assertEquals("{}\n", files(token).getString("app-settings.json"));
        // A tree grant must not expose the provider's private fixture controls.
        Bundle args = new Bundle();
        assertThrows(SecurityException.class, () -> context.getContentResolver().call(tree, "cleanup", null, args));
        provider(AUTHORITY, "revoke", run + "/ungranted");
        assertFalse(plugin.hasFolderPermission(tree));
        assertThrows(SecurityException.class, () -> context.getContentResolver().query(root, null, null, null, null));
    }
    @Test public void tokensRouteToIndependentFoldersAndDocumentCachesCannotCrossTrees() throws Exception {
        Uri a = folder("A"), b = folder("B");
        String tokenA = stage(a); JSONObject originalA = files(tokenA); activate(tokenA, originalA).success();
        assertTrue(plugin.hasFolderPermission(a));
        String tokenB = stage(b); JSONObject originalB = files(tokenB);
        assertEquals(a.toString(), preferences.getString("tree", null));
        assertEquals(originalA.toString(), files(tokenA).toString());
        apply(tokenB, originalB.getString("app-settings.json"), "{\"folder\":\"B\"}\n").success();
        assertEquals(originalA.toString(), files(tokenA).toString());
        JSONObject updatedB = files(tokenB); activate(tokenB, updatedB).success();
        assertTrue(plugin.hasFolderPermission(b)); assertFalse(plugin.hasFolderPermission(a));
        assertNotNull(apply(tokenA, "{}\n", "WRONG").failure);
        plugin = new Native();
        assertEquals(updatedB.toString(), files(activeToken()).toString());
    }
    @Test public void documentIdsRoundTripAcrossQueriesCreationAndTreeContainment() throws Exception {
        for (String authority : new String[] { AUTHORITY, AUTHORITY + ".other" }) {
            Uri tree = provider(authority, "fixture", run + "/A");
            Uri sibling = provider(authority, "fixture", run + "/A-other");
            String parentId = DocumentsContract.getTreeDocumentId(tree);
            Uri root = DocumentsContract.buildDocumentUriUsingTree(tree, parentId);
            Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentId);
            int count = 0;
            try (Cursor cursor = context.getContentResolver().query(children,
                new String[] { DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME },
                null, null, null)) {
                assertNotNull(cursor);
                while (cursor.moveToNext()) {
                    String childId = cursor.getString(0);
                    assertEquals(parentId + "/" + cursor.getString(1), childId);
                    Uri child = DocumentsContract.buildDocumentUriUsingTree(tree, childId);
                    assertEquals(parentId, DocumentsContract.getTreeDocumentId(child));
                    assertTrue(DocumentsContract.isChildDocument(context.getContentResolver(), root, child));
                    try (Cursor document = context.getContentResolver().query(child,
                        new String[] { DocumentsContract.Document.COLUMN_DOCUMENT_ID }, null, null, null)) {
                        assertNotNull(document);
                        assertTrue(document.moveToFirst());
                        assertEquals(childId, document.getString(0));
                    }
                    try (java.io.InputStream input = context.getContentResolver().openInputStream(child)) {
                        assertNotNull(input);
                        assertNotEquals(-1, input.read());
                    }
                    count++;
                }
            }
            assertEquals(2, count);
            Uri directory = DocumentsContract.createDocument(context.getContentResolver(), root,
                DocumentsContract.Document.MIME_TYPE_DIR, "nested space-λ");
            assertNotNull(directory);
            assertEquals(parentId + "/nested space-λ", DocumentsContract.getDocumentId(directory));
            Uri created = DocumentsContract.createDocument(context.getContentResolver(), directory, "application/json", "new #%.json");
            assertNotNull(created);
            assertEquals(parentId + "/nested space-λ/new #%.json", DocumentsContract.getDocumentId(created));
            assertTrue(DocumentsContract.isChildDocument(context.getContentResolver(), root, created));
            assertTrue(DocumentsContract.isChildDocument(context.getContentResolver(), directory, created));
            String siblingId = DocumentsContract.getTreeDocumentId(sibling);
            Uri siblingRoot = DocumentsContract.buildDocumentUriUsingTree(sibling, siblingId);
            assertFalse(DocumentsContract.isChildDocument(context.getContentResolver(), root, siblingRoot));
            Uri outsideTree = DocumentsContract.buildDocumentUriUsingTree(tree, siblingId + "/manifest.json");
            assertThrows(SecurityException.class, () -> context.getContentResolver().query(outsideTree, null, null, null, null));
        }
    }
    @Test public void staleCandidateSnapshotAndNullCandidateCannotActivateOrChangeTheOldFolder() throws Exception {
        Uri a = folder("A"), b = folder("B");
        String tokenA = stage(a); JSONObject originalA = files(tokenA); activate(tokenA, originalA).success();
        Call noCandidate = activate(tokenA, originalA); assertNotNull(noCandidate.failure);
        String tokenB = stage(b); JSONObject before = files(tokenB);
        apply(tokenB, "{}\n", "{\"external\":true}\n").success();
        assertNotNull(activate(tokenB, before).failure);
        assertEquals(a.toString(), preferences.getString("tree", null));
        assertEquals(originalA.toString(), files(tokenA).toString());
        Call discard = new Call(new JSObject().put("connection", tokenB)); plugin.discardFolder(discard); discard.success();
        assertTrue(plugin.hasFolderPermission(a)); assertFalse(plugin.hasFolderPermission(b));
    }
    @Test public void insufficientFlagsAndRevokedOpaqueProvidersNeverWriteOrQueryTheOldFolderDuringSelection() throws Exception {
        Uri a = folder("A"), b = folder("B");
        String tokenA = stage(a); activate(tokenA, files(tokenA)).success();
        assertThrows(SecurityException.class, () -> plugin.stageFolder(b, Intent.FLAG_GRANT_READ_URI_PERMISSION));
        provider(AUTHORITY, "revoke", run + "/A");
        Call unreadable = new Call(new JSObject().put("connection", tokenA)); plugin.read(unreadable); assertNotNull(unreadable.failure);
        String tokenB = stage(b); // The picker result is accepted without reading A.
        JSONObject before = files(tokenB);
        Call uncertainParent = activate(tokenB, before);
        assertTrue(uncertainParent.failure, uncertainParent.failure.contains("cannot verify separate folders"));
        assertEquals(a.toString(), preferences.getString("tree", null));
        assertEquals(before.toString(), files(tokenB).toString());
        Uri c = provider(AUTHORITY + ".other", "fixture", run + "/C");
        String tokenC = stage(c); activate(tokenC, files(tokenC)).success();
        assertEquals(c.toString(), preferences.getString("tree", null));
    }
    @Test public void interruptedSelectionAndUncertainReferencePersistenceAreRecoverableWithoutMixingFolders() throws Exception {
        Uri a = folder("A"), b = folder("B");
        String tokenA = stage(a); JSONObject original = files(tokenA); activate(tokenA, original).success();
        String abandoned = stage(b); files(abandoned);
        plugin = new Native(); assertEquals(original.toString(), files(activeToken()).toString());
        String tokenB = stage(b); JSONObject target = files(tokenB);
        plugin.failPersistence = 2;
        assertNotNull(activate(tokenB, target).failure);
        Call status = new Call(new JSObject()); plugin.status(status); assertTrue(status.success().result.getBoolean("uncertain"));
        Call blocked = new Call(new JSObject().put("connection", activeToken())); plugin.read(blocked); assertNotNull(blocked.failure);
        assertEquals(target.toString(), files(tokenB).toString());
        activate(tokenB, target).success();
        plugin = new Native(); assertEquals(target.toString(), files(activeToken()).toString());
    }
    @Test public void externalStorageCaseAliasesCannotBypassParentChildRejection() throws Exception {
        Uri a = DocumentsContract.buildTreeDocumentUri("com.android.externalstorage.documents", "primary:Documents/Bunkish");
        preferences.edit().putString("tree", a.toString()).commit();
        for (String id : new String[] { "PRIMARY:documents/BUNKISH/child", "primary:documents" }) {
            Uri nested = DocumentsContract.buildTreeDocumentUri(a.getAuthority(), id);
            assertThrows(java.io.IOException.class, () -> plugin.stageFolder(nested, RW));
        }
        assertEquals(a.toString(), preferences.getString("tree", null));
    }
    @Test public void uncertainPersistenceProtectsBothPossibleAuthoritativeFoldersFromNestedSetupWrites() throws Exception {
        Uri a = folder("A"), b = folder("B");
        String tokenA = stage(a); activate(tokenA, files(tokenA)).success();
        String tokenB = stage(b); JSONObject originalB = files(tokenB);
        plugin.failPersistence = 2;
        assertNotNull(activate(tokenB, originalB).failure);
        Uri nested = provider(AUTHORITY, "fixture", run + "/B/child");
        String tokenNested = stage(nested); JSONObject before = files(tokenNested);
        assertNotNull(apply(tokenNested, "{}\n", "WRONG").failure);
        assertEquals(before.toString(), files(tokenNested).toString());
    }
    @Test public void backupDestinationRemovesOnlyTheNewEmptyZipInsideTheActiveTestFolder() throws Exception {
        Uri a = folder("A"); String token = stage(a); JSONObject original = files(token); activate(token, original).success();
        Uri root = DocumentsContract.buildDocumentUriUsingTree(a, DocumentsContract.getTreeDocumentId(a));
        Uri destination = DocumentsContract.createDocument(context.getContentResolver(), root, "application/zip", "empty-backup.zip");
        File temporary = File.createTempFile("test-backup-", ".zip", context.getCacheDir());
        try {
            Map<String, String> source = new LinkedHashMap<>(); source.put("manifest.json", "{}");
            BackupArchive.writeZip(temporary, source);
            Call call = new Call(new JSObject().put("connection", token).put("temporaryZip", temporary.getName()));
            Method callback = DatasetStoragePlugin.class.getDeclaredMethod("backupDestination", PluginCall.class, ActivityResult.class);
            callback.setAccessible(true);
            callback.invoke(plugin, call, new ActivityResult(Activity.RESULT_OK, new Intent().setData(destination)));
            assertNotNull(call.failure);
            assertEquals(original.toString(), files(token).toString());
        } finally { temporary.delete(); }
    }
}
