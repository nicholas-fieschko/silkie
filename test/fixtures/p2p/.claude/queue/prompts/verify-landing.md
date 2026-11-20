   - It ends "VERIFY FAIL timeout": the deadline cut it short, which is not a failure. Run the
     same command with ` --resume` added, as a new Bash call; it runs only the steps that have
     not passed on these files. Up to {{resumes}} resumes. If the last still times out,
     return ready false, verifyRan true, verifyPassed false, verifyTimedOut true and the steps it
     names as still running.
   - Any other "VERIFY FAIL": return ready false, verifyRan true, verifyPassed false and the
     failure's step and last lines.
   Add up each run's seconds (its result line names them) as verifySeconds.
