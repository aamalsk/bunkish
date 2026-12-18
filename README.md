# Bunkish

Bunkish is an Android app for managing college timetables and tracking attendance. It shows subject-wise attendance and estimates how many classes you can miss while maintaining the app's 75% attendance minimum.

**v0.1.0 is the first public beta.** Bugs and slower operations may occur. Keep regular backups and check your records against your institution's official attendance.

## Features

- Create weekly timetables with subjects and class times.
- Record attendance, review past classes, and see subject-wise percentages and attendance margins.
- Manage separate semesters with their own timetables and attendance records.
- Back up and restore your data, and check for updates from GitHub within the app.

## Download and install

Requires **Android 10 or later (API 29+)**.

1. Open [GitHub Releases](https://github.com/aamalsk/bunkish/releases) and select the v0.1.0 beta release.
2. Download **Bunkish.apk** from the release assets.
3. Open the APK. If prompted, allow **Install unknown apps** for the browser or file manager you used, then complete installation.
4. When saving your first timetable, choose a data folder through Android's folder picker. `Documents/Bunkish` is recommended.

For later versions, use GitHub Releases or the app's update settings. Back up your data before updating.

## Data, privacy and backups

Attendance, timetables, semesters, drafts and preferences are saved as human-readable JSON files in the folder you select through Android's Storage Access Framework (SAF). This folder is the authoritative copy of your data; private app storage holds permission references, caches and temporary files.

Attendance tracking works offline and requires no account. Bunkish does not upload your attendance data or include analytics. Update checks contact GitHub, and downloading an update uses GitHub's download services. Automatic update checks can be disabled in Settings. Data files and backups are not encrypted by Bunkish; protect access to them.

Use **Settings → Storage, Backup & Restore → Create backup** to save a verified ZIP outside your active data folder. You can also copy the entire data folder with a file manager after pending saves finish. Keep a separate copy off the device for recovery if the device is lost.

To recover after reinstalling or moving to another device, copy the complete folder to the device and select it as Bunkish's data folder. Alternatively, use **Restore backup** to import a backup folder or ZIP. Restoring replaces the current dataset after confirmation and requires saving a verified backup of the current data first. Android's automatic app backup is disabled, so keep your own backups and preserve the selected folder.

## Development

Built with HTML, CSS, vanilla JavaScript, Vite and Capacitor. The application targets Android.

Install Node.js **22.12.0 or later**, npm, **JDK 21**, and the Android SDK with **API 36**. Configure the SDK location through Android Studio or `android/local.properties`.

```sh
git clone https://github.com/aamalsk/bunkish.git
cd bunkish
npm ci
npm run android:sync
cd android
./gradlew assembleDebug
```

On Windows, use `gradlew.bat assembleDebug`. The debug APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`. Run `npm test` from the repository root for the JavaScript tests. Release distribution requires a signed APK.

## Reporting bugs

Report problems through [GitHub Issues](https://github.com/aamalsk/bunkish/issues). Include the app version, Android version, device model, steps to reproduce, and expected and actual behaviour. Remove personal attendance data and private file paths from any logs you share.

## License and acknowledgements

Bunkish's application source code is licensed under the **GNU General Public License v3.0 (GPL-3.0)**. See [LICENSE](LICENSE) for the full terms.

The Bunkish name and Bunkish-specific logo artwork have separate [branding permissions](BRANDING.md), also [bundled with the app](public/licenses/BUNKISH_BRANDING.txt). To the extent the project owner holds applicable rights, they are excluded from the source code's GPL grant. The logo may be redistributed as included with unmodified official Bunkish releases; unrestricted branding or trademark use, branding modified or unrelated products with the logo, and implying official endorsement are not permitted by that policy.

The branding policy does not restrict GPL rights in the source code, revoke permissions already granted, change third-party licenses, or limit uses otherwise permitted by law. No registered trademark status is claimed. The logo's AI-generated provenance does not guarantee statutory copyright protection, ownership, exclusivity, originality, or non-infringement.

Third-party code and artwork retain their respective licenses and attribution requirements. See [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt), also [bundled with the app](public/licenses/THIRD_PARTY_LICENSES.txt), for the complete inventory and notices. The table and excerpts below cover selected components.

| Component | License |
| --- | --- |
| [Capacitor](https://github.com/ionic-team/capacitor) | [MIT](https://github.com/ionic-team/capacitor/blob/main/LICENSE) |
| [AndroidX](https://android.googlesource.com/platform/frameworks/support/) | [Apache-2.0](https://android.googlesource.com/platform/frameworks/support/+/androidx-main/LICENSE.txt) |
| [Apache Cordova Android](https://github.com/apache/cordova-android) | [Apache-2.0](https://github.com/apache/cordova-android/blob/master/LICENSE), [NOTICE](https://github.com/apache/cordova-android/blob/master/NOTICE) |
| [Lucide icons](https://lucide.dev), including Feather-derived icons | [ISC / MIT](https://github.com/lucide-icons/lucide/blob/main/LICENSE) |
| [Tabler Icons](https://tabler.io/icons) | [MIT](https://github.com/tabler/tabler-icons/blob/main/LICENSE) |
| [Vite](https://vite.dev) (build tooling) | [MIT and bundled dependency notices](https://github.com/vitejs/vite/blob/main/packages/vite/LICENSE.md) |

<details>
<summary>MIT and ISC copyright and permission notices</summary>

MIT License — Capacitor, Feather-derived icons, Tabler Icons and Vite, respectively:

```text
Copyright (c) 2017-present Drifty Co.
Copyright (c) 2013-present Cole Bemis
Copyright (c) 2020-2026 Paweł Kuna
Copyright (c) 2019-present, VoidZero Inc. and Vite contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

ISC License — Lucide:

```text
Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

</details>
