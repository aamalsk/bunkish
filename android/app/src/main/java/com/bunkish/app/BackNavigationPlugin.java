package com.bunkish.app;

import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Routes Android back presses and gestures to the web layer when non-root UI state is active. */
@CapacitorPlugin(name = "BackNavigation")
public class BackNavigationPlugin extends Plugin {
    private OnBackPressedCallback backCallback;
    private boolean canHandleBack = false;

    @Override
    public void load() {
        super.load();
        backCallback = new OnBackPressedCallback(canHandleBack) {
            @Override
            public void handleOnBackPressed() {
                if (!hasListeners("backPressed")) {
                    setEnabled(false);
                    getActivity().getOnBackPressedDispatcher().onBackPressed();
                    return;
                }
                notifyListeners("backPressed", new JSObject());
            }
        };
        getBridge().executeOnMainThread(() ->
            getActivity().getOnBackPressedDispatcher().addCallback(getActivity(), backCallback)
        );
    }

    @PluginMethod
    public void setEnabled(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        canHandleBack = enabled;
        getBridge().executeOnMainThread(() -> {
            if (backCallback != null) {
                backCallback.setEnabled(enabled);
            }
            call.resolve();
        });
    }

    @Override
    protected void handleOnDestroy() {
        if (backCallback != null) {
            backCallback.remove();
            backCallback = null;
        }
        super.handleOnDestroy();
    }
}
