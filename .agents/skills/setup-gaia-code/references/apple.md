# iPhone, iPad and Mac

Select the destination first. Check the selected revision's `README.md` and `docs/RELEASES.md`. The current minimums are iOS or iPadOS 18.6 and macOS 14.

- **Mac**. If a release includes a Developer ID package, verify the matching checksum, publisher, stapled ticket and Gatekeeper assessment using the release guide before installing.
- **iPhone and iPad**. Use an available, trusted iOS distribution or build on a Mac. A macOS package installs only on Mac. An iOS simulator build cannot run on a physical device. Check actual distribution availability before promising TestFlight or an App Store install.

## Build from source on a Mac

Use Xcode with the iOS 26 and macOS 26 SDKs. Start in a fresh `gaia-code-apple` checkout with an unused sibling path named `ios`. The Xcode project resolves both Swift packages there. Follow `docs/DEVELOPMENT.md` and stop on any failed step.

```sh
git clone https://github.com/gaia-framework/gaia-ios.git ../ios &&
sdk=$(cat SDK_REVISION) &&
git -C ../ios fetch origin "$sdk" &&
git -C ../ios switch --detach "$sdk" &&
test "$(git -C ../ios rev-parse HEAD)" = "$sdk" &&
open GaiaCode.xcodeproj
```

Select the **GaiaCode** scheme and run on **My Mac**, the requested iPhone or iPad simulator, or the connected device. Check simulator availability with `xcrun simctl list devices available`. For hardware or Keychain checks choose the development team in Xcode and confirm signing locally. Keep local signing settings and provisioning files out of commits.

## Connect

Save any offline notes before pairing. Pairing closes the offline review and can discard unsaved notes. Choose **Pair with GAIA**, fill **Server** with the issuing HTTPS endpoint ending in `/api/v1`, enter **Pairing code** and choose **Connect**. On the same device, use Assistant's **Copy code** before switching apps. If the code expires, use **Pair again**.

Check **New session → Repository**, base branch and host. A single approved target may appear as a fixed value. Verify each requested destination separately.
