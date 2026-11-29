# GitHub

Follows the GitHub Actions runs of your repositories, on github.com or GitHub Enterprise.

## What it does

- A failed run you started, or one on a shared branch, is read for its cause (the failing step and its error lines) and mentioned the way a colleague would.
- A flaky run can be re-run with one yes.
- A fresh failure can wake the proactive check, so you hear about it soon.

## What you need

- An access token that can read your repositories' Actions runs.
- The repositories to watch: the setup lists the ones your token reaches, the clones on this computer first.

## Cost

Free: GitHub's REST API within its rate limit (a few requests per repository every few minutes). No model calls.
