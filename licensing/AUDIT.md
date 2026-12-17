# Bunkish third-party release audit — 2026-12-17

The third-party notice set has been finalized for the current dependency lockfile and Android release configuration. Application logic, dependency versions, the repository `LICENSE`, and `README.md` were not changed. The root notice copy is synchronized because the existing Gradle task packages it independently of the public web assets.

## Distributed components and assets

The resolved `releaseRuntimeClasspath` contains 46 external runtime AAR/JAR artifacts, listed individually in `runtime-artifacts.json` and the finalized notice. Every original binary matched a fresh download from its authoritative Maven repository. Matching source archives and POMs were also retrieved for all 46 artifacts. Their digests, embedded legal resources, source copyright notices and runtime class counts are recorded in that inventory.

The release DEX defines all 4,768 runtime classes from these external artifacts, plus Capacitor's compiled project classes. Emoji2's `libs/repackaged.jar` was inspected separately: it contains 45 FlatBuffers Java 1.12.0 runtime classes and four generated Noto Emoji metadata classes. The matching Emoji2 source archive omits this repackaged code. FlatBuffers notices include the distinct Google copyrights from 2008, 2014, 2017 and 2019; generated metadata carries the 2017 Android Open Source Project notice.

All 49 relocated FlatBuffers/metadata classes were compared using `javap -p -c -s -constants`. The comparison normalizes package relocation, constant pool indices, whitespace, `ldc_w` versus `ldc`, and instruction offsets/branch destinations. All 45 runtime classes match Maven's FlatBuffers 1.12.0 binary. Compiling the two pinned Noto metadata sources against that binary produced all four matching generated classes. This is an instruction/signature comparison, not a claim of byte-identical class files or a known historical Noto checkout date. Sources and results are in `repackaged-components.json`, `flatbuffers-bytecode.json`, and `metadata-bytecode.json`.

AndroidX WebKit also repackages Chromium boundary interfaces. Matching Maven source headers supply all distinct Chromium notices. Its boundary reflection utility is byte-identical to Chromium 136.0.7103.60; this establishes a comparison revision, not the import revision of every interface. See `chromium-boundary.json`.

The generated web source map identifies Capacitor core as the only external application module. The map was used for auditing and is not shipped. Rolldown's module-preload polyfill, minified independently with the locked Rolldown version, matches the first 670 bytes of the shipped JS exactly. Capacitor's native bridge is also bundled. The generated `cordova.js` and `cordova_plugins.js` placeholders are empty. No additional fonts, images or external web modules were found in the public asset inventory.

All 37 inline icons have inventory records. Thirty-four match upstream drawing attributes exactly; three retain equivalent drawing commands with concatenated paths (archive, archive-arrow-up and storage-database). All 27 recorded upstream SVG hashes for copied icons match direct downloads. The Lucide, historical Lucide and Tabler license texts are consolidated into section 2 of `THIRD_PARTY_LICENSES.txt`. Their copyright notices and the complete Feather-derived icon list are retained; identical MIT/ISC terms are shared by reference. Each icon now records the consolidated local path, the applicable subsection and its original upstream license URL. The three separate icon license files have been removed. The ten retained icons have verified comparison sources, but their historical import versions remain unknown; no import dates or ownership were invented.

All 31 launcher/splash PNG/XML/color resources match Capacitor 8.6.3's upstream Android template byte for byte. The 26 packaged PNGs also match the source RGBA pixels after AAPT2 processing. The retained Android robot vector is distributed despite not being the adaptive launcher's foreground reference. Google's attribution and the complete CC BY 3.0 legal code are now included. The robot's original template modification date remains unknown and is disclosed.

Build-only dependencies are excluded: Gradle/AGP, Capacitor CLI tooling beyond its copied template resources, Vite/Rolldown tooling beyond emitted code, the Kotlin compiler, test libraries, and five AAR `lint.jar` payloads. Only `classes.jar` and `libs/*.jar` from AARs are runtime class inputs. Metadata-only platform/BOM coordinates do not contribute independent code. Kotlin compiler notices, Noto font licenses, and tooling dependency licenses were not added for code/assets that are not shipped. No native shared libraries are packaged.

## Legal text preservation and consolidation

There are 200 successful source comparisons covering complete licenses, NOTICE content, and attribution/copyright excerpts. The MIT body shared by Capacitor/Vite/Rolldown and the icon libraries, the ISC body shared by both Lucide notices, and Apache terms shared across the runtime are each reproduced once. All distinct original Apache appendices are retained. Concatenating the source-selected output spans reconstructs each upstream license exactly, including whitespace. Kotlin's identical Apache/GWT/Guava texts and JSpecify/FlatBuffers Apache text share the same reproduced spans. Lucide's original ISC/MIT text, including the full Feather-derived icon list, and the historical Lucide and Tabler licenses can each be reconstructed byte for byte from spans in the consolidated notice. No separate icon license file is required.

The full Cordova 14.0.1 NOTICE is preserved. All eight embedded AndroidX license resources match the reproduced common Apache terms. No additional NOTICE files were present in the 46 original runtime binaries or matching source archives. The original FlatBuffers 1.12.0 source distribution's Apache license and source headers supply its notices; no separate upstream NOTICE was found. The polyfill README's truncated MIT excerpt was not used as a complete license: the complete Guy Bedford notice was retrieved from es-module-shims 0.12.1, explicitly as a license-text source rather than an asserted import revision.

`license-text-comparisons.json` records URLs, SHA-256 hashes, archive members, source excerpts/ranges and exact destination byte spans. `verify.py --upstream` fetches authoritative sources again and compares the reconstructed bytes. Google's HTML attribution is compared against its rendered text with HTML entities/whitespace normalized; the attribution wording itself is unchanged. All license documents are compared as raw bytes.

Primary sources include:

- [Google Maven](https://dl.google.com/dl/android/maven2/) and [Maven Central](https://repo.maven.apache.org/maven2/): exact versioned binaries, source JARs and POMs; individual direct URLs are recorded in `runtime-artifacts.json`.
- [Capacitor 8.6.3](https://github.com/ionic-team/capacitor/tree/8.6.3), including its license and Android template resources.
- [Lucide pinned revision](https://github.com/lucide-icons/lucide/tree/4efd7845f98665cbc764c055fa90f3ac526ffc90), [Lucide 0.468.0](https://github.com/lucide-icons/lucide/tree/0.468.0), and [Tabler pinned revision](https://github.com/tabler/tabler-icons/tree/e38c1c2c9bce814509e68e0da4c02e1438d9231c).
- [Cordova 14.0.1 NOTICE](https://github.com/apache/cordova-android/blob/14.0.1/NOTICE) and LICENSE; [Kotlin 2.0.21 license inventory](https://github.com/JetBrains/kotlin/blob/v2.0.21/license/README.md); [Coroutines 1.8.1](https://github.com/Kotlin/kotlinx.coroutines/blob/1.8.1/LICENSE.txt); [Annotations 23.0.0](https://github.com/JetBrains/java-annotations/blob/23.0.0/LICENSE.txt); [JSpecify 1.0.0](https://github.com/jspecify/jspecify/blob/v1.0.0/LICENSE).
- [FlatBuffers 1.12.0](https://github.com/google/flatbuffers/tree/v1.12.0), [pinned Noto metadata sources](https://android.googlesource.com/platform/external/noto-fonts/+/5254d1e7e65c6826ee5a7a797ad6927c2714355d/emoji-compat-flatbuffers/src/java/androidx/text/emoji/flatbuffer/), and [Chromium comparison license](https://chromium.googlesource.com/chromium/src/+/refs/tags/136.0.7103.60/LICENSE).
- [Vite 8.4.0](https://github.com/vitejs/vite/blob/v8.4.0/LICENSE), [Rolldown 1.3.4](https://github.com/rolldown/rolldown/blob/v1.3.4/LICENSE), [its polyfill source](https://github.com/rolldown/rolldown/blob/v1.3.4/crates/rolldown_plugin_vite_module_preload_polyfill/src/module-preload-polyfill.js), and [es-module-shims license](https://github.com/guybedford/es-module-shims/blob/0.12.1/LICENSE).
- [Google's Android robot attribution](https://developer.android.com/distribute/marketing-tools/brand-guidelines) and [Creative Commons' archived original CC BY 3.0 plain text](https://github.com/cc-archive/legalcode-pre-2014-06-26/blob/4d2de083a6dcc5095ed1a30885bc48f868b9bb55/by_3.0.txt).

## Build and packaging verification

`npm ci --ignore-scripts`, `npm run build`, `npx cap sync android`, and Gradle `:app:assembleRelease` completed. Temporary writable npm/Gradle caches were used because the host caches are read-only. The installed Gradle 8.14.3 distribution and Android SDK were used without changing project build settings.

The resulting APK is `android/app/build/outputs/apk/release/app-release-unsigned.apk`:

```
SHA-256: 684c3d9893b5829228c07b3f521b4ef0c678b0c56465555aac9c4a60511ed608
DEX class definitions: 5330
Native .so files: 0
```

Both `assets/THIRD_PARTY_LICENSES.txt` and `assets/public/licenses/THIRD_PARTY_LICENSES.txt` match the finalized notice bytes. The icon inventory and separate Bunkish GPL copy are included under `assets/public/licenses/` and readable from the ZIP archive. All three icon licenses are represented in the consolidated third-party notice; the deleted standalone copies are absent from the APK. Bunkish's existing GPL text is copied unchanged into a separate `BUNKISH_LICENSE.txt`; the repository `LICENSE` is untouched. `apk-packaging.json` records hashes, resource matches, class coverage, and generated class categories.

Accessibility verification covers readable APK entries and the existing Capacitor local asset route: `WebViewLocalServer.hostAssets("public")` resolves dotted paths such as `/licenses/THIRD_PARTY_LICENSES.txt` from the public asset directory. There is no newly added notices screen/link, and installed-device UI navigation was not tested. The APK is unsigned; signing and any on-device release acceptance remain outside this notice-file change. No claim of signed/distributed release or general legal certification is made.

Recheck with:

```sh
python3 licensing/verify.py --upstream --apk android/app/build/outputs/apk/release/app-release-unsigned.apk
npm test -- --test-concurrency=1
```

All 200 upstream text comparisons, 46 binary/source/POM comparisons, 31 template resource comparisons, 37 upstream SVG hashes, complete external runtime DEX class inclusion, and packaged notice byte comparisons passed. All 369 tests passed in the initial audit's serial run. After icon-license consolidation, both relevant icon provenance/license tests passed again. The initial default parallel run had three reported failures in storage integration timing checks; those same tests passed in the complete serial rerun. No unrelated application changes were made to address those timing failures. `git diff --check` passed.

## Folder icon provenance follow-up — 2026-12-17

The modified folder-open and folder-symlink drawings were replaced with unmodified drawing elements from official Lucide commit `4efd7845f98665cbc764c055fa90f3ac526ffc90`, retaining the existing symbol IDs and 24 × 24 viewBox. The source URLs and full upstream SVG SHA-256 hashes are recorded in `public/licenses/icon-sources.json`; both hashes match the existing downloaded-source evidence in `asset-comparisons.json`, whose `recorded_hash_matches` values are now true. Lucide ISC attribution remains covered by notice section 2.1. The pinned revision is the actual source of these replacements; the previous drawings’ historical import versions remain unknown.

The other ten retained drawings are unchanged. Seven match upstream visible drawing attributes exactly; archive, archive-arrow-up and storage-database use equivalent commands with concatenated paths. Their pinned revisions establish verified comparisons, not historical import versions. In particular, archive-arrow-up matches Lucide 0.468.0 archive-restore without proving that release was originally imported.

The APK hashes and packaging results above describe the earlier audit build. No replacement APK was built or checked for this follow-up; the changed icon inventory must be repackaged before those assets can be claimed current in an APK.

## Remaining limitations

No unresolved license-text or shipped-component inventory blocker was found. Historical import revisions for retained inline drawings and the original Android robot template modification date are unknown; these are retained as provenance disclosures rather than invented revisions. The evidence covers this lockfile, build and APK. Dependency, code or asset changes require a fresh audit. Public distribution still requires a signed APK; on-device notices navigation was not verified.
