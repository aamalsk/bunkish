package com.bunkish.app;

import android.graphics.Color;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import androidx.activity.SystemBarStyle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(DatasetStoragePlugin.class);
        registerPlugin(RestoreStoragePlugin.class);
        registerPlugin(BackNavigationPlugin.class);
        registerPlugin(AppUpdaterPlugin.class);
        registerPlugin(WelcomePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(
            this,
            SystemBarStyle.dark(Color.TRANSPARENT),
            SystemBarStyle.dark(Color.TRANSPARENT)
        );
    }
}
