VERIFY: run only the check commands this prompt gives you, never a hand-assembled chain of your
own: the quick one covers what you changed, and the full one runs at landing. Run each with the
Bash tool's timeout at its maximum. On a failure, read its output for the step that failed. On
a timeout, run it once more; a second timeout goes under unverified, not a third try.
