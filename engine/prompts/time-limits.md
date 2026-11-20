TIME LIMITS: nobody is watching, and a hung command stalls this slot until someone notices. Run
anything that can hang (a local server, a watcher, a network call, a long build) under
`timeout <seconds>` or with the Bash tool's timeout. A step that fails or hangs twice doesn't
get a third try: record it under forOwner (or unverified) and move on.
