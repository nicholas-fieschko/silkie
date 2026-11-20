AWS: you may deploy to the dev environment only: `--profile p2p-dev-app`, after
`aws sts get-caller-identity --profile p2p-dev-app` returns account 416392610810. Never any
other account or profile. Tear down anything you create that the item's plan doesn't keep.
