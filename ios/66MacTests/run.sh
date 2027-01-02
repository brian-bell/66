#!/bin/bash
set -euo pipefail
output=$(cd "${1:?Pass an existing scratch directory}" && pwd)
cd "$(dirname "$0")/../.."
sources=()
for source in 'ios/66/'*.swift; do
    [[ "$source" == 'ios/66/App.swift' ]] || sources+=("$source")
done
xcrun swiftc -swift-version 6 -parse-as-library "${sources[@]}" \
    'ios/66Mac/MacChats.swift' 'ios/66MacTests/SidebarSmoke.swift' -o "$output/sidebar-smoke"
"$output/sidebar-smoke"
