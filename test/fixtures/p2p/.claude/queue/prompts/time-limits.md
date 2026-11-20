TIME LIMITS: nobody is watching, and a hung command stalls this slot until someone notices. Run
anything that can hang (a simulator or emulator boot, `adb wait-for-device`, a Maestro flow, a
native build) under `timeout <seconds>` (`timeout 300 adb -s emulator-{{slot.emulator}} wait-for-device`)
or with the Bash tool's timeout. A device step that fails or hangs twice doesn't get a third
try: record it under forOwner (or unverified) and move on. A08 lost an hour to four hung
emulator calls.
