# 66 for iPhone and Mac

The SwiftUI app connects to the 66 service and loads chats from it. It remembers the last chat’s ID and keeps the API key in the device-only Keychain, accessible while the phone is unlocked. See the [Xcode project](../ios/SixtySix.xcodeproj/project.pbxproj) for the minimum iOS version.

## Run on iPhone

Open [`ios/SixtySix.xcodeproj`](../ios/SixtySix.xcodeproj) in Xcode and select the **SixtySix** scheme. To run the unsigned unit tests from the repository root, use `xcrun simctl list devices available` to find an iPhone simulator’s ID and substitute it below.

```sh
xcodebuild -project "ios/SixtySix.xcodeproj" -scheme SixtySix \
  -destination 'id=SIMULATOR_UDID' -only-testing:SixtySixTests \
  -parallel-testing-enabled NO CODE_SIGNING_ALLOWED=NO test
```

The native journeys use a disposable local service with fixture data. After installing repository dependencies, run `node ios/test-service.mjs "<scratch-directory>"` from the repository root with an existing scratch directory. In another terminal, use the same `xcodebuild` command, replacing `-only-testing:SixtySixTests` with `-only-testing:SixtySixUITests` and adding `-skip-testing:SixtySixUITests/NativeJourneys/testKeychainRelaunchSignOutAndRejection` for the unsigned run. Simulator Debug builds accept a loopback HTTP address and the `-in-memory-key` option. Stop the test service when finished.

## Install through TestFlight

1. Serve 66 privately over HTTPS with **Tailscale Serve**. Set `HTTPS_ORIGIN` in the [service configuration](linux-mint-service.md#configuration-and-checks) to the same HTTPS origin, including any nondefault port and without a trailing slash. The phone must be on the same tailnet. Tailscale HTTPS certificates publish the machine’s DNS name in certificate transparency logs.
2. Sign in to Xcode with an Apple Account on the Apple Developer Program distribution team. For first-time setup, use the [release script](../ios/testflight.sh) with `--provision` for a local distribution export. Then create the matching app record in App Store Connect using the bundle identifier in the [Xcode project](../ios/SixtySix.xcodeproj/project.pbxproj).

   ```sh
   DEVELOPMENT_TEAM=YOUR_TEAM_ID ios/testflight.sh --provision
   ```

3. Run the script without a flag to archive the latest commit fetched from `origin/main` and upload it to internal TestFlight. For a manual upload, use `--organizer` and choose **Distribute App → TestFlight Internal Only**. Add an internal tester in App Store Connect and replace the build before it expires. [Apple’s TestFlight overview](https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview/)

   ```sh
   DEVELOPMENT_TEAM=YOUR_TEAM_ID ios/testflight.sh
   ```

4. On the iPhone, accept the TestFlight invitation, install 66, and connect Tailscale. Enter the private HTTPS server address and the same API key used on the web. Send a message and wait for its reply to verify the connection.

Connect or reauthorize Google in the web app on the server. On the iPhone, you can edit the saved settings, use existing connections, and copy editable Gmail reply suggestions.

## Run on Mac

In the same Xcode project, select **SixtySixMac → My Mac** and run. Sign in with your server’s private HTTPS address and API key. Use **⌘N** to start a chat and **⌘Return** to send.

Use **Message options** beside the composer to attach files or paste an attachment. Review the model input before sending. Open a sent attachment’s menu to download or delete it.

Use **Message actions** beside a reply to save an editable draft or comparison, save a memory, or inspect the memories used in the reply. Open saved outputs from the transcript or **Conversation options**. Review a research brief in chat before starting it.

The sidebar opens **Routines**, **Watches**, **Activity**, and **Settings**. Review and activate watch drafts in chat. Open a watch from **Watches** or **Activity** to inspect its checks and alerts or jump back to its chat.

The unsigned Mac CI job builds the app and UI test bundle and runs a sidebar state smoke test. To run the state smoke locally, pass an existing scratch directory. It needs no service, credentials or Keychain access.

```sh
bash "ios/66MacTests/run.sh" "<scratch-directory>"
```

To run the separate Mac sign-in and streaming UI test, start the disposable service on its Mac test port from the repository root after installing dependencies.

```sh
node ios/test-service.mjs "$(mktemp -d)" 4966
```

In another terminal, run the Mac scheme’s UI test. It uses a separate login Keychain entry for fixture credentials.

```sh
xcodebuild -project ios/SixtySix.xcodeproj -scheme SixtySixMac \
  -destination 'platform=macOS' -parallel-testing-enabled NO test
```
