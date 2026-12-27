#!/bin/bash
set -euo pipefail

usage() {
  echo 'Usage: DEVELOPMENT_TEAM=<Apple team ID> ios/testflight.sh [--provision | --organizer]'
  echo 'Archives origin/main and uploads to internal TestFlight using the Apple Account in Xcode.'
  echo 'Use --provision for a local-only distribution export before creating the first app record.'
  echo 'Use --organizer to open the archive in Xcode Organizer instead of uploading.'
}

mode=${1:---upload}
if [[ $# -gt 1 ]]; then
  usage >&2
  exit 2
fi
case "$mode" in
  --help|-h) usage; exit 0 ;;
  --upload|--provision|--organizer) ;;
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
# Distribution export signs without requiring a development-device profile at archive time.
xcodebuild -project "$work/source/ios/SixtySix.xcodeproj" -scheme SixtySix \
  -configuration Release -destination 'generic/platform=iOS' \
  -derivedDataPath "$work/DerivedData" -archivePath "$archive" \
  "DEVELOPMENT_TEAM=$team" CODE_SIGNING_ALLOWED=NO archive

if [[ "$mode" == --organizer ]]; then
  keep_archive=true
  printf 'Archive: %s\n' "$archive"
  open -a Xcode "$archive"
  echo 'In Organizer, choose Distribute App, then TestFlight Internal Only.'
  exit 0
fi

destination=upload
if [[ "$mode" == --provision ]]; then
  destination='export'
fi
options="$work/ExportOptions.plist"
cat > "$options" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>$destination</string>
  <key>signingStyle</key><string>automatic</string>
  <key>teamID</key><string>$team</string>
  <key>testFlightInternalTestingOnly</key><true/>
</dict>
</plist>
EOF

xcodebuild -exportArchive -archivePath "$archive" -exportPath "$work/export" \
  -exportOptionsPlist "$options" -allowProvisioningUpdates
if [[ "$mode" == --provision ]]; then
  echo 'Local distribution export succeeded. Now create the matching App Store Connect record.'
fi
