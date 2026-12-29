# Android phones and tablets

Use Android 8.0 (API 26) or newer. For a signed APK check the app revision’s `docs/release.md`. Verify the published checksum and the signing certificate against a trusted fingerprint. A debug build can conflict with a signed install. Preserve app data and choose a separate emulator if the signing keys differ.

## Build from source

Use JDK 21, Android SDK Platform 37.0, Build Tools 37.0.0 and Platform Tools. Check `JAVA_HOME` and `ANDROID_HOME`. Use a fresh `gaia-code-android` checkout with an unused sibling path `../gaia-android`. Follow `docs/development.md`. In a POSIX shell run the following commands, stopping on any error.

```sh
git clone https://github.com/gaia-framework/gaia-android.git ../gaia-android &&
sdk=$(cat gradle/code-sdk-revision.txt) &&
git -C ../gaia-android fetch origin "$sdk" &&
git -C ../gaia-android switch --detach "$sdk" &&
test "$(git -C ../gaia-android rev-parse HEAD)" = "$sdk" &&
bash gradlew "-PpilotSdk=../gaia-android/sdk/code" :app:assembleDebug
```

On Windows, use PowerShell 7 from the app root.

```powershell
$sdk = (Get-Content gradle/code-sdk-revision.txt -Raw -ErrorAction Stop).Trim()
if ($sdk -notmatch '^[0-9a-f]{40}$') { throw 'Check the SDK pin.' }
git clone https://github.com/gaia-framework/gaia-android.git ../gaia-android &&
    git -C ../gaia-android fetch origin $sdk &&
    git -C ../gaia-android switch --detach $sdk
if ($LASTEXITCODE -or (git -C ../gaia-android rev-parse HEAD) -ne $sdk) {
    throw 'Check the SDK checkout before building.'
}
.\gradlew.bat "-PpilotSdk=../gaia-android/sdk/code" :app:assembleDebug
if ($LASTEXITCODE) { throw 'The debug build failed.' }
```

Keep the SDK's parent version catalog. The explicit SDK path disambiguates adjacent checkouts.

Choose the intended device with `adb devices`. For a fresh install set `serial` to that device ID and run `adb -s "$serial" install app/build/outputs/apk/debug/app-debug.apk`. If an install fails, check the signing key and OS version before retrying. Do not uninstall to work around a mismatch.

## Connect

1. Open GAIA Code and fill **Server URL** first. Production requires HTTPS. For a debug emulator and a local API, forward a free device port with `adb -s "$serial" reverse --no-rebind tcp:24562 tcp:3001` and enter `http://127.0.0.1:24562`. Adjust the host port to the running server. Remove only the mapping you created with `adb -s "$serial" reverse --remove tcp:24562` when finished.
2. When pairing the phone that runs Android Assistant, use signed-in Assistant web on a second screen if possible. Switching apps closes the Android Assistant pairing dialog and clears the standalone code field. Enter the code last. **Stay connected until this pairing expires** is optional. If a saved connection fails during an outage, try **Retry saved connection** first. Disconnecting can remove encrypted drafts.
3. Return to the task list on a phone or use the side navigation on a tablet. Check **New task → Repository and host** without starting work. Review `docs/connection.md` if access or a draft needs recovery.
