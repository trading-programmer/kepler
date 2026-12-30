# Session browser

A session that leads your Chrome takes a picture, looks at it, clicks, and takes the next one. This plugin gives your sessions a browser made for them: a page comes as text, everything that can be pressed or filled in has a number, and a session gives several steps in one call.

## What it does

- **A browser of its own.** The Chrome, Chromium or Edge you have, with its own profile. Your tabs, your sign-ins and your history are not in it.
- **Opens when it is needed** and closes after a while without use. A session that goes on later finds its page again.
- **Each session has its own tabs**; several work side by side.
- **You can watch.** *Show its window* in the settings, or a session opens the window when you have to sign in somewhere. What you signed in to stays signed in; at sites that keep you only until the browser is closed, until Kepler starts anew.

## What it does not do

- Buy, pay, send, publish or delete without your word: the session has to have asked you, and has to say so with the step.
- Hide what it is. Some sites turn machines away; then the session leaves it at that, or you do the step yourself.
- Upload keys, password files, hidden files or Kepler's own data.
- Open the sites you list under *Stay away from*, not over a redirect either; a part of another page that comes from there is not read.

These are rails for a session that means well, not a wall: a session can run scripts in a page.

## What lies where

- `data/browser/profile`: the profile with the sign-ins. `data/browser/downloads`: what was downloaded.
- `~/.claude.json`: the entry `kepler-browser`, there while the plugin is on. Switched off, it is gone with Kepler's next start.
