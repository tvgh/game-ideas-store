#!/bin/bash
set -euo pipefail

# Also support an isolated local SDK without changing the machine's global toolchain.
local_tools="$HOME/.local/share/ke-wan-ji/android"
if [[ -z "${JAVA_HOME:-}" && -d "$local_tools/jdk/Contents/Home" ]]; then
  export JAVA_HOME="$local_tools/jdk/Contents/Home"
fi
if [[ -z "${ANDROID_HOME:-}" && -z "${ANDROID_SDK_ROOT:-}" && -d "$local_tools/sdk" ]]; then
  export ANDROID_HOME="$local_tools/sdk"
fi
bash android/gradlew -p android :app:assembleDebug
mkdir -p packages
cp android/app/build/outputs/apk/debug/app-debug.apk packages/gameidea-debug.apk
