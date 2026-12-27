# 66 for iPhone

The native app uses SwiftUI on iPhone with iOS 26 or later. It connects to the existing 66 service; it does not run the service on the phone or save offline copies of chats. It remembers the last chat’s ID, not its contents, and stores the API key in the device-only Keychain while the phone is unlocked.

## Run locally

Open [`ios/SixtySix.xcodeproj`](../ios/SixtySix.xcodeproj) in Xcode, select the **SixtySix** scheme and an iPhone simulator. For an unsigned simulator build and unit tests, use a bootable iPhone simulator’s name:

```sh
xcodebuild -project "ios/SixtySix.xcodeproj" -scheme SixtySix \
  -destination 'platform=iOS Simulator,name=iPhone 17' \
  -only-testing:SixtySixTests CODE_SIGNING_ALLOWED=NO test
```

The native journeys use the existing local 66 test service, not a production server or account. After installing repository dependencies, run `node "ios/test-service.mjs" "<scratch-directory>"` from the repository root. In another terminal, use the same `xcodebuild` command with `-only-testing:SixtySixUITests`, `-skip-testing:SixtySixUITests/NativeJourneys/testKeychainRelaunchSignOutAndRejection`, and `-parallel-testing-enabled NO`. Only simulator Debug builds accept the test address `http://127.0.0.1:3966` and the `-in-memory-key` test launch option. Stop the local test service when finished.

## Install through TestFlight

1. Keep 66 private. Serve it over HTTPS with **Tailscale Serve**, not Funnel. Set [`HTTPS_ORIGIN`](../.env.example) in the [service configuration](linux-mint-service.md) to the same HTTPS origin, including any nondefault port and without a trailing slash. The phone must be on the same tailnet. Tailscale HTTPS certificates expose the machine’s DNS name in public certificate transparency logs, not the service itself.
2. With an Apple Developer Program membership and the distribution team selected, register the app’s bundle identifier and create its app record in App Store Connect. Archive the Release build for an iPhone destination in Xcode, then upload it to App Store Connect for TestFlight. Use an internal tester in App Store Connect and replace the build before its TestFlight expiry. See Apple’s [TestFlight overview](https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview/).
3. On the iPhone, join the TestFlight invitation and install 66. Connect Tailscale. Enter the private HTTPS server address and the same API key used on the web. Send a message and wait for its reply to confirm the installation.

Google connection and reauthorization still happen in the web app on the server. The iPhone can change the saved settings and use existing connections, but it cannot send Gmail replies. It only generates editable suggestions you can copy.
