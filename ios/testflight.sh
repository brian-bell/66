#!/bin/bash
set -euo pipefail

usage() {
  echo 'Usage: DEVELOPMENT_TEAM=<Apple team ID> ios/testflight.sh [--organizer]'
  echo 'Archives origin/main using the Apple Account signed in to Xcode.'
  echo 'Uploads to internal TestFlight, or opens the signed archive in Xcode Organizer.'
}

mode=${1:---upload}
if [[ $# -gt 1 ]]; then
  usage >&2
  exit 2
fi
case "$mode" in
  --help|-h) usage; exit 0 ;;
  --upload|--organizer) ;;
  *) usage >&2; exit 2 ;;
esac

team=${DEVELOPMENT_TEAM:-}
if [[ ! "$team" =~ ^[A-Z0-9]{10}$ ]]; then
  echo 'Set DEVELOPMENT_TEAM to your Apple Developer team ID before running.' >&2
  exit 2
fi

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
git -C "$repo" fetch origin main
revision=$(git -C "$repo" rev-parse FETCH_HEAD)
work=$(mktemp -d "${TMPDIR:-/tmp}/66-testflight.XXXXXXXX")
keep_archive=false
cleanup() {
  if "$keep_archive"; then
    rm -rf -- "$work/source" "$work/DerivedData"
  else
    rm -rf -- "$work"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir "$work/source"
git -C "$repo" archive "$revision" -- 'ios' | tar -xf - -C "$work/source"
printf 'Archiving 66 from main at %s\n' "$revision"
archive="$work/66.xcarchive"
xcodebuild -project "$work/source/ios/SixtySix.xcodeproj" -scheme SixtySix \
  -configuration Release -destination 'generic/platform=iOS' \
  -derivedDataPath "$work/DerivedData" -archivePath "$archive" \
  -allowProvisioningUpdates "DEVELOPMENT_TEAM=$team" CODE_SIGN_STYLE=Automatic archive

if [[ "$mode" == --organizer ]]; then
  keep_archive=true
  printf 'Signed archive: %s\n' "$archive"
  open -a Xcode "$archive"
  echo 'In Organizer, choose Distribute App, then TestFlight Internal Only.'
  exit 0
fi

options="$work/ExportOptions.plist"
cat > "$options" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>signingStyle</key><string>automatic</string>
  <key>teamID</key><string>$team</string>
  <key>testFlightInternalTestingOnly</key><true/>
</dict>
</plist>
EOF

xcodebuild -exportArchive -archivePath "$archive" -exportPath "$work/export" \
  -exportOptionsPlist "$options" -allowProvisioningUpdates
