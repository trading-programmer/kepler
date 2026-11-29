# Jenkins Groovy

Jenkins' script console for Kepler.

## What it does

- Runs Groovy scripts on your Jenkins, with the Jenkins plugin's URL, user and API token.
- Other plugins use it for fixed jobs, for example reading the credentials a pipeline uses; without this plugin they skip those jobs.
- If you switch on **Tools for Claude sessions**, your Claude sessions get a Groovy tool. Every script waits for your explicit yes.

## Careful

A Groovy script runs on the Jenkins controller with full rights: it can read every stored credential and change anything. That is why the plugin is off by default, its tools for Claude sessions too.

## What you need

- The Jenkins plugin, set up.
- A Jenkins user with administrator rights (Overall/Administer), which the script console needs.

## Cost

Nothing.
