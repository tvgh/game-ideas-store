#!/bin/bash
set -euo pipefail
out="$PWD/packages"
derived="${DERIVED_DATA_PATH:-$PWD/ios/DerivedData}"
mkdir -p "$out"
for sdk in iphoneos iphonesimulator; do
  xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug \
    -sdk "$sdk" -derivedDataPath "$derived" -destination "generic/platform=$([ "$sdk" = iphoneos ] && echo iOS || echo 'iOS Simulator')" \
    CODE_SIGNING_ALLOWED=NO build
  app="$derived/Build/Products/Debug-$sdk/App.app"
  test -f "$app/public/index.html"
  if [ "$sdk" = iphoneos ]; then
    staging=$(mktemp -d)
    mkdir "$staging/Payload"
    ditto "$app" "$staging/Payload/App.app"
    ditto -c -k --keepParent "$staging/Payload" "$out/gameidea-unsigned.ipa"
    rm -rf "$staging"
  else
    ditto -c -k --keepParent "$app" "$out/gameidea-simulator.zip"
  fi
done
