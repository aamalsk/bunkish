package com.bunkish.app;

import android.content.Context;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Approved exception: only welcome completion lives outside the SAF dataset. */
@CapacitorPlugin(name = "Welcome")
public class WelcomePlugin extends Plugin {
    @PluginMethod
    public void getCompletion(PluginCall call) {
        JSObject result = new JSObject();
        result.put("completed", getContext().getSharedPreferences("bunkish-welcome", Context.MODE_PRIVATE)
            .getBoolean("completed", false));
        call.resolve(result);
    }

    @PluginMethod
    public void complete(PluginCall call) {
        getBridge().execute(() -> {
            if (getContext().getSharedPreferences("bunkish-welcome", Context.MODE_PRIVATE)
                    .edit().putBoolean("completed", true).commit()) {
                call.resolve();
            } else {
                // commit() also changes the in-memory value on failure.
                getContext().getSharedPreferences("bunkish-welcome", Context.MODE_PRIVATE)
                    .edit().putBoolean("completed", false).commit();
                call.reject("Could not persist welcome completion.");
            }
        });
    }
}
