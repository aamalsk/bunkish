package com.bunkish.app;

import static org.junit.Assert.*;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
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
        args.putString("package", context.getPackageName());
        Bundle reply = context.getContentResolver().call(Uri.parse("content://" + authority), method, null, args);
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
    private Call apply(String token, String before, String after) {
        Call call = new Call(new JSObject().put("connection", token).put("checks", new JSObject().put("app-settings.json", before))
            .put("writes", new JSObject().put("app-settings.json", after)));
        plugin.apply(call); return call;
    }
    @After public void cleanup() {
        for (String authority : new String[] { AUTHORITY, AUTHORITY + ".other" }) {
            try { provider(authority, "cleanup", run); } catch (Exception ignored) { /* Not every test creates both providers. */ }
        }
        for (android.content.UriPermission permission : context.getContentResolver().getPersistedUriPermissions()) {
            if (permission.getUri().toString().contains(Uri.encode(run))) {
                context.getContentResolver().releasePersistableUriPermission(permission.getUri(), RW);
            }
        }
        context.deleteSharedPreferences(run);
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
