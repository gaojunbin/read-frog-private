#!/bin/bash
set -euo pipefail

# Run after package:safari. A keychain profile keeps notarization credentials out of the build.
identity=${READFROG_DEVELOPER_ID:-}
profile=${READFROG_NOTARY_PROFILE:-}
if [[ -z "$identity" && -z "$profile" ]]; then
  signing=(CODE_SIGN_IDENTITY=-)
elif [[ "$identity" == "Developer ID Application: "* && -n "$profile" ]]; then
  signing=(CODE_SIGN_STYLE=Manual "CODE_SIGN_IDENTITY=$identity" OTHER_CODE_SIGN_FLAGS=--timestamp)
else
  echo "Set both READFROG_DEVELOPER_ID (Developer ID Application) and READFROG_NOTARY_PROFILE, or neither for a beta." >&2
  exit 1
fi

version=$(plutil -extract version raw -o - .output/safari-mv3/manifest.json)
work=$(mktemp -d "$PWD/.output/macos.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
xcodebuild -project .output/apple/ReadFrog/ReadFrog.xcodeproj -scheme "ReadFrog (macOS)" \
  -configuration Release -destination "generic/platform=macOS" -derivedDataPath "$work/build" \
  "ARCHS=arm64 x86_64" ONLY_ACTIVE_ARCH=NO REGISTER_WITH_LAUNCH_SERVICES=NO \
  ENABLE_HARDENED_RUNTIME=YES "${signing[@]}" -quiet build

contents="$work/ReadFrog-$version"
mkdir "$contents"
app="$contents/ReadFrog.app"
ditto "$work/build/Build/Products/Release/ReadFrog.app" "$app"
extension="$app/Contents/PlugIns/ReadFrog Extension.appex"
for bundle in "$app" "$extension"; do
  plist="$bundle/Contents/Info.plist"
  for key in CFBundleShortVersionString CFBundleVersion; do
    if [[ "$(plutil -extract "$key" raw -o - "$plist")" != "$version" ]]; then
      echo "Expected $key to be $version in $bundle" >&2
      exit 1
    fi
  done
  executable=$(plutil -extract CFBundleExecutable raw -o - "$plist")
  lipo "$bundle/Contents/MacOS/$executable" -verify_arch arm64 x86_64
done
codesign --verify --deep --strict "$app"
cp LICENSE "$contents/LICENSE.txt"

base="ReadFrog-$version-macOS-universal"
if [[ -z "$identity" ]]; then
  # Finder can reject an unsigned disk image from Safari before the user can open the app.
  name="$base-beta.zip"
  ditto -c -k --keepParent "$contents" "$work/$name"
  unzip -tq "$work/$name"
  echo "Beta build with ad hoc signing. Safari requires permission to run unsigned extensions."
else
  name="$base.dmg"
  image="$work/$name"
  ln -s /Applications "$contents/Applications"
  hdiutil create -volname "ReadFrog $version" -fs HFS+ -format UDZO -srcfolder "$contents" "$image"
  codesign --sign "$identity" --timestamp "$image"
  xcrun notarytool submit "$image" --keychain-profile "$profile" --wait
  xcrun stapler staple "$image"
  xcrun stapler validate "$image"
  hdiutil verify "$image"
fi
mv "$work/$name" ".output/$name"
shasum -a 256 ".output/$name"
