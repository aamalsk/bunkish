# Android compatibility

The v0.1.0 public beta temporarily requires **Android 10 or newer (API 29+)**.
The shared `minSdkVersion` in `android/variables.gradle` controls the app and its
Capacitor/Cordova modules; Gradle merges this requirement into the packaged manifest.
The compile and target SDK versions remain 36.

Android 7–9 (API 24–28) support is deferred. BUG-001 in the
[v0.1.0 prerelease report](.agents/audits/prerelease-v0.1.0-repository-and-android-2026-12-13.md)
tracks the unresolved custom-provider containment check that calls the API-29
`DocumentsContract.isChildDocument(ContentResolver, Uri, Uri)` overload.
Raising the minimum SDK excludes affected OS versions from this beta; it does not
fix the underlying implementation defect.

Before lowering the minimum SDK, implement safe containment handling on older
Android versions, pass Android lint at the restored minimum, and verify separate
and nested folder switching and backup destinations on API 24 or 28 and API 29+.
Rejected operations must preserve existing data. No storage format or migration
changes are part of this temporary compatibility restriction.
