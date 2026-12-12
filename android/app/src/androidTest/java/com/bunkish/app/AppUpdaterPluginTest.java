package com.bunkish.app;

import static org.junit.Assert.*;
import android.content.Context;
import android.view.WindowManager;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.io.File;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.TimeUnit;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Exercises the real window flag, native lifecycle fallback and serialized cache cleanup. */
@RunWith(AndroidJUnit4.class)
public class AppUpdaterPluginTest {
    private static class Native extends AppUpdaterPlugin {
        BridgeActivity activity;
        @Override public BridgeActivity getActivity() { return activity; }
        @Override public Context getContext() { return activity; }
    }
    private static class Call extends PluginCall {
        final CountDownLatch done = new CountDownLatch(1);
        String failure;
        Call() { super(null, "AppUpdater", "test", "test", new JSObject()); }
        @Override public void resolve() { done.countDown(); }
        @Override public void reject(String message, String code, Exception error) { failure = message; done.countDown(); }
        void await() throws Exception { assertTrue(done.await(5, TimeUnit.SECONDS)); }
    }
    private static Field field(String name) throws Exception {
        Field field = AppUpdaterPlugin.class.getDeclaredField(name); field.setAccessible(true); return field;
    }
    private static void screen(Native plugin) throws Exception {
        Method method = AppUpdaterPlugin.class.getDeclaredMethod("updateScreenOn"); method.setAccessible(true); method.invoke(plugin);
    }
    private static boolean screenOn(Native plugin) {
        return (plugin.activity.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) != 0;
    }
    private static void drain(Native plugin) throws Exception {
        CountDownLatch drained = new CountDownLatch(1);
        ((ExecutorService) field("worker").get(plugin)).execute(drained::countDown);
        assertTrue(drained.await(5, TimeUnit.SECONDS));
    }
    @Test public void cancellationClearsWindowImmediatelyThenRemovesBothPackages() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            Native plugin = new Native();
            File directory = java.nio.file.Files.createTempDirectory("updater-cancel").toFile();
            File partial = new File(directory, "Bunkish.apk.part"), apk = new File(directory, "Bunkish.apk");
            partial.createNewFile(); apk.createNewFile(); field("directory").set(plugin, directory);
            Call cancel = new Call();
            scenario.onActivity(activity -> {
                plugin.activity = activity;
                try {
                    field("downloading").set(plugin, true); field("busy").set(plugin, true);
                    screen(plugin); assertTrue(screenOn(plugin));
                    plugin.cancel(cancel); assertFalse(screenOn(plugin));
                } catch (Exception e) { throw new AssertionError(e); }
            });
            cancel.await(); assertNull(cancel.failure); assertFalse(partial.exists()); assertFalse(apk.exists());
            scenario.onActivity(activity -> plugin.handleOnDestroy()); directory.delete();
        }
    }
    @Test public void stopDisconnectsAnActiveDownloadButPreservesAnExternalInstall() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            Native plugin = new Native();
            File directory = java.nio.file.Files.createTempDirectory("updater-external").toFile();
            File apk = new File(directory, "Bunkish.apk"); apk.createNewFile(); field("directory").set(plugin, directory);
            boolean[] disconnected = { false };
            HttpURLConnection connection = new HttpURLConnection(new URL("https://github.com")) {
                @Override public void disconnect() { disconnected[0] = true; }
                @Override public boolean usingProxy() { return false; }
                @Override public void connect() {}
            };
            scenario.onActivity(activity -> {
                plugin.activity = activity;
                try {
                    field("downloading").set(plugin, true); field("connection").set(plugin, connection);
                    screen(plugin); assertTrue(screenOn(plugin)); plugin.handleOnStop();
                    assertFalse(screenOn(plugin)); assertTrue(disconnected[0]);
                    assertTrue(field("cancelled").getBoolean(plugin)); assertTrue(field("backgroundCancelled").getBoolean(plugin));
                    // Both permission settings and package installation use this external state.
                    field("downloading").set(plugin, false); field("cancelled").set(plugin, false);
                    field("external").set(plugin, true); field("verified").set(plugin, true);
                    plugin.handleOnStop(); assertFalse(field("cancelled").getBoolean(plugin));
                    assertTrue(apk.exists()); assertTrue(field("verified").getBoolean(plugin));
                    plugin.handleOnDestroy(); assertFalse(screenOn(plugin));
                } catch (Exception e) { throw new AssertionError(e); }
            });
            assertTrue(apk.exists()); apk.delete(); directory.delete();
        }
    }
    @Test public void failedDownloadReleasesScreenAndCleansBeforeReply() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            Native plugin = new Native();
            File directory = java.nio.file.Files.createTempDirectory("updater-failure").toFile();
            File partial = new File(directory, "Bunkish.apk.part"); partial.createNewFile(); field("directory").set(plugin, directory);
            Call download = new Call();
            scenario.onActivity(activity -> { plugin.activity = activity; plugin.download(download); });
            download.await(); assertNotNull(download.failure); drain(plugin); assertFalse(partial.exists());
            scenario.onActivity(activity -> { assertFalse(screenOn(plugin)); plugin.handleOnDestroy(); });
            directory.delete();
        }
    }
}
