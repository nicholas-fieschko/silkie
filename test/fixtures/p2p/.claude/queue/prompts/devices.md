DEVICES: this slot's own, and nothing else. Never boot, install to, uninstall from or erase any
simulator {{butSim}}, or any emulator or AVD not named {{slot.device}}.
{{ios}}
{{android}}
- Screenshots and taps: the mobile MCP with device id {{simOr}}emulator-{{slot.emulator}},
  as listed by mobile_list_available_devices.
- Metro on port {{slot.metro}}, started in the app workspace:
  `cd {{slot.dir}}/apps/mobile && npx expo start --port {{slot.metro}}`; `RCT_METRO_PORT={{slot.metro}}` for an iOS build,
  `-PreactNativeDevServerPort={{slot.metro}}` for Android.
- When you finish, shut your devices down and stop your Metro.
