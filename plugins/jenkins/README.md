# Jenkins

Connects any Jenkins, http or https, with a user and an API token.

## What it does

- Failed builds of the pipelines you watch are read for their cause and show up in the morning edition.
- Your Claude sessions can list pipelines, read consoles and, after your explicit yes, trigger builds.

## What you need

- Your Jenkins URL, your user and an API token from your user's settings in Jenkins.
- The folders to watch: the setup reads them from your Jenkins to pick from.

## Cost

Jenkins itself costs nothing here. The failure analysis makes one fast-model call per failed build, a fraction of a cent each.
