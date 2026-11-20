4. Devices. Never boot, modify or delete any device not named for a slot above; Nick's everyday
   simulator and AVD hold his data. For each slot:
   - Shut down what a stopped run left running: its simulator if booted (by UDID), an emulator
     on its console port (`adb -s emulator-<console> emu kill`), and a process listening on its
     Metro port (`lsof -nP -iTCP:<port> -sTCP:LISTEN`), but only if that process's command line
     (`ps -o command= -p <pid>`) contains {{worktreeRoot}}.
   - iOS simulator named exactly as the slot's devices, an {{simulator.name}}
     ({{simulator.display}}). Find the devices of that exact name in
     `xcrun simctl list devices --json`. Keep one whose `deviceTypeIdentifier` is
     `{{simulator.type}}`, if any, and reuse it. Each other device of that exact name,
     a duplicate or one of another type (an older size), you shut down and delete by its UDID
     (`xcrun simctl shutdown <udid>`, then `xcrun simctl delete <udid>`), listing in repaired
     "<slot>: replaced simulator <udid> (<its deviceTypeIdentifier>)" for one of another type.
     If none of that type is left, `xcrun simctl create <name> {{simulator.type}}
     <newest iOS runtime in `xcrun simctl list runtimes available`>`. A simulator not named
     for a slot is never shut down or deleted, whatever its type.
     Then read `xcrun simctl list devices --json`: agents address the simulator only by its
     UDID, so add { slot, udid, runtime, deviceType } to simulators only if exactly one device
     has that name and it is available (`isAvailable` true). runtime is the key it sits under,
     written like "iOS 26.3"; deviceType is its `deviceTypeIdentifier` exactly as listed.
     Otherwise leave the slot out and report it as a problem; never pick one of several. If that
     one device's deviceType is not `{{simulator.type}}`, still add it and also report
     "<slot>: simulator <udid> is <its deviceTypeIdentifier>" as a problem.
   - Android AVD named as the slot's devices. Reuse it if `~/Library/Android/sdk/emulator/emulator
     -list-avds` has it. Otherwise use `avdmanager create avd` if it is on PATH; if not (this Mac
     has no cmdline-tools), write the two files by hand, which a cold boot has been seen to accept.
     `~/.android/avd/<name>.ini`:
       avd.ini.encoding=UTF-8
       path=<absolute ~>/.android/avd/<name>.avd
       path.rel=avd/<name>.avd
       target=android-<N>
     and `~/.android/avd/<name>.avd/config.ini` (shown for {{firstDevice}}), with <N> the
     newest API level that has `~/Library/Android/sdk/system-images/android-<N>/google_apis/arm64-v8a`:
       AvdId={{firstDevice}}
       avd.ini.displayname={{firstDevice}}
       avd.ini.encoding=UTF-8
       abi.type=arm64-v8a
       hw.cpu.arch=arm64
       hw.cpu.ncore=4
       hw.ramSize=2048
       disk.dataPartition.size=6442450944
       image.sysdir.1=system-images/android-<N>/google_apis/arm64-v8a/
       tag.id=google_apis
       target=android-<N>
       hw.device.name=small_phone
       hw.lcd.width=720
       hw.lcd.height=1280
       hw.lcd.density=320
       hw.keyboard=yes
       hw.gpu.enabled=yes
       hw.gpu.mode=auto
       hw.audioInput=yes
     Copy nothing else from another AVD. Confirm it appears in `-list-avds`. Don't boot it.
     List each slot that has its AVD in avds.
