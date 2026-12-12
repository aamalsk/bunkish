package com.bunkish.app;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.WindowManager;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Objects;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Disposable, foreground-only updater. No attendance storage or storage permissions. */
@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private volatile boolean cancelled;
    private volatile boolean downloading, backgroundCancelled;
    private volatile HttpURLConnection connection;
    private volatile boolean busy;
    private volatile boolean verified, external;
    private File directory;
    private String verifiedVersion;

    @Override public void load() {
        directory = new File(getContext().getCacheDir(), "updates");
        // Cleanup waits until getInfo, after Capacitor has restored any pending activity result.
    }
    @Override protected Bundle saveInstanceState() {
        Bundle state = super.saveInstanceState();
        if (state == null) state = new Bundle();
        state.putBoolean("updaterExternal", external);
        return state;
    }
    @Override protected void restoreState(Bundle state) {
        external = state.getBoolean("updaterExternal", false);
        busy = external;
    }
    private void externalFinished(String status) {
        JSObject event = new JSObject(); event.put("status", status);
        notifyListeners("externalResult", event);
    }
    private boolean cleanup() {
        verified = false;
        verifiedVersion = null;
        boolean removed = directory == null || UpdateDownload.deletePackages(directory);
        if (!removed) android.util.Log.w("BunkishUpdater", "Could not remove disposable update files.");
        return removed;
    }
    private synchronized boolean claim(PluginCall call) {
        if (busy) { call.reject("An update operation is already active."); return false; }
        busy = true; cancelled = false; return true;
    }
    private synchronized void release() { busy = false; external = false; }
    private PackageInfo installed() throws Exception {
        return getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), signingFlags());
    }
    private int signingFlags() { return Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES; }
    private long versionCode(PackageInfo info) { return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode; }

    @PluginMethod public void getInfo(PluginCall call) {
        worker.execute(() -> {
            try {
                if (!busy && !external) cleanup();
                JSObject result = new JSObject(); result.put("version", installed().versionName);
                result.put("externalPending", external);
                long timestamp = 0;
                File marker = new File(directory, "last-check");
                if (marker.isFile()) try (DataInputStream in = new DataInputStream(new FileInputStream(marker))) { timestamp = in.readLong(); } catch (IOException ignored) { /* A lost cache marker must not hide the installed version. */ }
                result.put("lastAutomaticCheck", timestamp); call.resolve(result);
            } catch (Exception e) { call.reject("Could not read the installed application version.", e); }
        });
    }
    @PluginMethod public void recordAutomaticCheck(PluginCall call) {
        worker.execute(() -> {
            try {
                if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("Cache unavailable.");
                try (DataOutputStream out = new DataOutputStream(new FileOutputStream(new File(directory, "last-check")))) { out.writeLong(System.currentTimeMillis()); }
                call.resolve();
            } catch (Exception e) { call.reject("Could not cache the update check time.", e); }
        });
    }
    @PluginMethod public void fetchLatest(PluginCall call) {
        if (!claim(call)) return;
        worker.execute(() -> {
            try {
                HttpURLConnection request = (HttpURLConnection) new URL("https://api.github.com/repos/aamalsk/bunkish/releases/latest").openConnection();
                connection = request;
                request.setConnectTimeout(15000); request.setReadTimeout(20000); request.setInstanceFollowRedirects(false);
                request.setRequestProperty("Accept", "application/vnd.github+json");
                request.setRequestProperty("X-GitHub-Api-Version", "2022-11-28");
                request.setRequestProperty("User-Agent", "Bunkish-Android");
                int status = request.getResponseCode();
                String body = "";
                if (status == 200) {
                    try (InputStream in = request.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                        byte[] buffer = new byte[8192]; int n;
                        while ((n = in.read(buffer)) != -1) {
                            if (out.size() + n > 2 * 1024 * 1024) throw new IOException("Release information is too large.");
                            out.write(buffer, 0, n);
                        }
                        body = out.toString(StandardCharsets.UTF_8.name());
                    }
                }
                JSObject result = new JSObject(); result.put("status", status); result.put("body", body);
                disconnect(); release(); call.resolve(result);
            } catch (Exception e) { release(); call.reject("Unable to check for updates. Check your connection and try again.", e); }
            finally { disconnect(); }
        });
    }
    private void disconnect() { HttpURLConnection active = connection; connection = null; if (active != null) active.disconnect(); }
    private void progress(String id, String phase, long bytes, long total) {
        JSObject event = new JSObject(); event.put("id", id); event.put("phase", phase); event.put("bytes", bytes); event.put("total", total);
        notifyListeners("downloadProgress", event);
    }
    private void updateScreenOn() {
        getActivity().runOnUiThread(() -> {
            if (downloading && !cancelled) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        });
    }
    @Override protected void handleOnStop() {
        // Native fallback if WebView visibility delivery is delayed or suspended.
        synchronized (this) {
            if (!downloading || external) return;
            backgroundCancelled = true;
            cancelled = true;
        }
        updateScreenOn();
        disconnect();
    }
    @PluginMethod public void download(PluginCall call) {
        synchronized (this) {
            if (!claim(call)) return;
            downloading = true;
            backgroundCancelled = false;
        }
        updateScreenOn();
        worker.execute(() -> {
            boolean success = false;
            Exception failure = null;
            try {
                if (!cleanup()) throw new IOException("Could not remove the previous update. Try again.");
                String id = call.getString("id"), digest = call.getString("digest"), version = call.getString("version");
                Object sizeValue = call.getData().opt("size");
                Long parsedSize = sizeValue instanceof Number ? ((Number) sizeValue).longValue() : null;
                if (parsedSize != null && (((Number) sizeValue).doubleValue() != parsedSize.doubleValue() || parsedSize > 9007199254740991L)) parsedSize = null;
                final Long expected = parsedSize;
                if (id == null || version == null || !version.matches("v?(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)") || expected == null || expected <= 0
                    || digest == null || !digest.matches("sha256:[a-fA-F0-9]{64}")) throw new IOException("Invalid update metadata.");
                URL url = new URL(call.getString("url", "")); UpdateDownload.validateUrl(url, true);
                if (!url.getPath().equals("/aamalsk/bunkish/releases/download/" + version + "/Bunkish.apk")) throw new IOException("Release and APK address do not match.");
                if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("Update cache unavailable.");
                if (directory.getUsableSpace() < expected + 1024 * 1024) throw new IOException("Not enough storage to download the update.");
                HttpURLConnection request = null;
                for (int redirects = 0; redirects <= 5; redirects++) {
                    if (cancelled) throw new IOException("Download cancelled.");
                    UpdateDownload.validateUrl(url, redirects == 0);
                    request = (HttpURLConnection) url.openConnection(); connection = request;
                    request.setConnectTimeout(15000); request.setReadTimeout(20000); request.setInstanceFollowRedirects(false);
                    request.setRequestProperty("Accept-Encoding", "identity");
                    int status = request.getResponseCode();
                    if (status == 200) break;
                    if (status != 301 && status != 302 && status != 303 && status != 307 && status != 308) throw new IOException("APK download failed (HTTP " + status + ").");
                    String location = request.getHeaderField("Location");
                    if (location == null || redirects == 5) throw new IOException("Invalid APK redirect.");
                    url = new URL(url, location); disconnect(); request = null;
                }
                if (request == null) throw new IOException("APK download failed.");
                File partial = new File(directory, "Bunkish.apk.part");
                long[] lastEvent = { 0 };
                try (InputStream in = request.getInputStream(); FileOutputStream out = new FileOutputStream(partial)) {
                    UpdateDownload.copy(in, out, expected, digest, () -> cancelled, bytes -> {
                        long now = android.os.SystemClock.elapsedRealtime();
                        if (now - lastEvent[0] >= 200 || bytes == expected) { lastEvent[0] = now; progress(id, "downloading", bytes, expected); }
                    });
                    out.getFD().sync();
                }
                File apk = new File(directory, "Bunkish.apk");
                if (!partial.renameTo(apk)) throw new IOException("Could not prepare the downloaded APK.");
                progress(id, "verifying", expected, expected);
                verifyPackage(apk, version);
                synchronized (this) {
                    if (cancelled) throw new IOException("Download cancelled.");
                    verifiedVersion = version; verified = true; success = true;
                    downloading = false;
                }
                // Retain the operation lock until cancelled or the installer returns.
            } catch (Exception e) { failure = e; }
            finally {
                disconnect();
                downloading = false;
                updateScreenOn();
                if (!success) { cleanup(); release(); }
            }
            if (success) call.resolve();
            else call.reject(cancelled ? "Download cancelled." : failure.getMessage(), backgroundCancelled ? "DOWNLOAD_BACKGROUNDED" : null, failure);
        });
    }
    private void verifyPackage(File file, String expectedVersion) throws Exception {
        PackageManager manager = getContext().getPackageManager();
        PackageInfo candidate = manager.getPackageArchiveInfo(file.getAbsolutePath(), signingFlags());
        PackageInfo current = installed();
        if (candidate == null || !getContext().getPackageName().equals(candidate.packageName)) throw new IOException("APK package identity verification failed.");
        if (!Objects.equals(candidate.versionName, expectedVersion.replaceFirst("^v", ""))) throw new IOException("APK version does not match the release.");
        if (versionCode(candidate) <= versionCode(current)) throw new IOException("APK version code must be newer than the installed app.");
        Signature[] have, next, history;
        if (Build.VERSION.SDK_INT >= 28) {
            if (current.signingInfo == null || candidate.signingInfo == null) throw new IOException("APK signing information is missing.");
            have = current.signingInfo.getApkContentsSigners(); next = candidate.signingInfo.getApkContentsSigners();
            history = candidate.signingInfo.hasMultipleSigners() ? next : candidate.signingInfo.getSigningCertificateHistory();
        } else { have = current.signatures; next = candidate.signatures; history = next; }
        if (have == null || next == null || history == null || have.length == 0 || next.length == 0) throw new IOException("APK signing information is missing.");
        boolean compatible;
        if (have.length == 1 && next.length == 1) compatible = Arrays.asList(history).contains(have[0]);
        else compatible = new HashSet<>(Arrays.asList(have)).equals(new HashSet<>(Arrays.asList(next)));
        if (!compatible) throw new IOException("APK signing identity is incompatible with this installation.");
    }
    @PluginMethod public void cancel(PluginCall call) {
        synchronized (this) {
            if (external) { call.reject("Wait for Android's update screen to return."); return; }
            cancelled = true;
        }
        updateScreenOn();
        disconnect();
        worker.execute(() -> {
            boolean removed = cleanup(); release();
            if (removed) call.resolve();
            else call.reject("Could not remove temporary update files. Download the update again to retry cleanup.");
        });
    }
    private boolean canInstall() {
        return Build.VERSION.SDK_INT >= 26 ? getContext().getPackageManager().canRequestPackageInstalls()
            : Settings.Secure.getInt(getContext().getContentResolver(), Settings.Secure.INSTALL_NON_MARKET_APPS, 0) == 1;
    }
    @PluginMethod public void installationPermission(PluginCall call) {
        JSObject result = new JSObject(); result.put("allowed", canInstall()); call.resolve(result);
    }
    @PluginMethod public void openInstallationSettings(PluginCall call) {
        synchronized (this) {
            if (!verified || external) { call.reject("No verified update is waiting."); return; }
            external = true;
        }
        getActivity().runOnUiThread(() -> {
            try {
                Intent intent = Build.VERSION.SDK_INT >= 26
                    ? new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()))
                    : new Intent(Settings.ACTION_SECURITY_SETTINGS);
                startActivityForResult(call, intent, "permissionReturned");
            } catch (Exception e) { external = false; worker.execute(() -> { cleanup(); release(); call.reject("Android could not open installation settings.", e); }); }
        });
    }
    @ActivityCallback private void permissionReturned(PluginCall call, ActivityResult result) {
        external = false;
        if (call == null || !canInstall() || !verified) {
            worker.execute(() -> { cleanup(); release(); externalFinished("cancelled"); if (call != null) { JSObject response = new JSObject(); response.put("allowed", false); call.resolve(response); } });
        } else { JSObject response = new JSObject(); response.put("allowed", true); call.resolve(response); }
    }
    @PluginMethod public void install(PluginCall call) {
        synchronized (this) {
            if (!verified || external || !canInstall()) { call.reject("A verified update and installation permission are required."); return; }
            external = true;
        }
        worker.execute(() -> {
            try {
                File apk = new File(directory, "Bunkish.apk");
                verifyPackage(apk, verifiedVersion);
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
                Intent intent = new Intent(Intent.ACTION_INSTALL_PACKAGE).setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION).putExtra(Intent.EXTRA_RETURN_RESULT, true);
                getActivity().runOnUiThread(() -> {
                    try { startActivityForResult(call, intent, "installerReturned"); }
                    catch (Exception e) { worker.execute(() -> { cleanup(); release(); call.reject("Android could not open the package installer.", e); }); }
                });
            } catch (Exception e) { cleanup(); release(); call.reject(e.getMessage(), e); }
        });
    }
    @ActivityCallback private void installerReturned(PluginCall call, ActivityResult result) {
        // Android owns installation. A launch alone never means success.
        worker.execute(() -> {
            cleanup(); release();
            String status = result.getResultCode() == Activity.RESULT_OK ? "completed" : result.getResultCode() == Activity.RESULT_CANCELED ? "cancelled" : "failed";
            externalFinished(status);
            if (call == null) return;
            JSObject response = new JSObject();
            response.put("status", status);
            call.resolve(response);
        });
    }
    @Override protected void handleOnDestroy() {
        // Keep a file handed to Android intact until its activity returns or a fresh process starts.
        cancelled = true;
        downloading = false;
        updateScreenOn();
        if (!external) { disconnect(); worker.execute(this::cleanup); }
        worker.shutdown();
    }
}
