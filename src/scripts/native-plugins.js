import { Capacitor, registerPlugin } from '@capacitor/core';

const plugins = new Map();

export function requireNativePlugin(name) {
  if (Capacitor.getPlatform() !== 'android') {
    throw new Error('Bunkish requires the Android app.');
  }
  if (!Capacitor.isPluginAvailable(name)) {
    throw new Error(`Required Android plugin ${name} is unavailable. Rebuild and synchronize the Android app.`);
  }
  if (!plugins.has(name)) plugins.set(name, registerPlugin(name));
  return plugins.get(name);
}
