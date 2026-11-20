- iOS simulator "{{slot.device}}", {{simulatorKind}}, UDID {{sim.udid}} ({{sim.runtime}}). Build, boot, install, launch and
  shut it down by that UDID, never by name or "booted": a destination by name resolves only
  against the newest iOS runtime. Build from the shell with these two lines, in order. The first
  runs `pod install` when node_modules is newer than the last one, because expo-sqlite's
  podspec copies its sqlite3 sources in at pod install and `npm ci` deletes them. It checks
  first that CocoaPods is 1.16 or later, which older versions fail with a parse error:
  `cd {{slot.dir}}/apps/mobile/ios && if [ .pod-install-stamp -nt {{slot.dir}}/node_modules/.package-lock.json ]; then echo 'pods up to date'; else npx tsx {{slot.dir}}/apps/mobile/scripts/check-cocoapods.ts && timeout 600 pod install && touch .pod-install-stamp; fi`
  `xcodebuild -workspace {{slot.dir}}/apps/mobile/ios/Plan2Prosper.xcworkspace -scheme Plan2Prosper -destination 'platform=iOS Simulator,id={{sim.udid}}' -derivedDataPath {{slot.dir}}/apps/mobile/ios/build`
  The derived data stays in WORKTREE because the DerivedData root's precompiled-module caches
  are shared by every checkout and slot, which broke builds with `_Builtin_stdarg`. The app is
  `{{slot.dir}}/apps/mobile/ios/build/Build/Products/Debug-iphonesimulator/Plan2Prosper.app`. Then
  `xcrun simctl boot|install|launch|shutdown {{sim.udid}} …`. Don't build through the
  xcodebuild MCP: its committed defaults name Nick's simulator and a relative apps/mobile/ios/
  that resolves to his checkout, and its defaults profile is shared by every slot.
