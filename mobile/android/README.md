# Kepler for Android

The Android companion for a self-hosted Kepler server. It talks to your own server directly —
no cloud relay, no push service, no account.

## What it does

- **Voice** — tap the mic, talk, and Kepler answers aloud; or type. The conversation stays on screen as a chat, with
  the steps Kepler takes while it works, and picks up what you said on the PC. A photo from the camera, pictures or any
  file go along with a message (the + beside the field, or Android's Share from another app); files need the
  assistant session on the server (`assistant.session.enabled`). When an answer asks you something, the mic opens
  again by itself and waits up to half a minute for your reply, so a conversation goes on without the wake word or a
  tap; a short beep opens it, a rising double tone sends what you said, a low one closes it when nothing came.
- **Orbit** — the server's orbit page (sessions, Teams, backlog) in the app, with the phone's own
  speech recognition for dictation and the photo picker for attachments. The headset in a session's chat speaks its
  answers; hands-free you just talk with it, the screen off or not (a notification says so and switches it off).
  A tap on a Kepler's name, then *Voice*, picks who speaks for it, or makes a voice out of a minute of your talking
  ([Voice studio](../../plugins/voice-studio/README.md)).
- **Notifications** — things the server brings up on its own, and open questions from your coding sessions (answer
  them straight from the notification; urgent ones ring like a call and turn into a hands-free conversation). A link the assistant sends to the phone opens right from its notification.
  *Messages at once* in the settings brings them within seconds while the app is closed. With it on, "play Spotify" also
  starts Spotify on this phone, closed or not.
  Work you
  ordered from the phone is reported here alone, the PC stays silent; while the app is open it reads the report aloud.
- **Knowledge training** — swipe through the server's open fact checks (Settings → Knowledge training); answers wait
  on the phone while the server is out of reach.
- **Desk display** — while charging, a clock with your next meeting and mails that need you.
- **Widget and Quick Settings tiles** — next meeting plus a mic button; "talk to Kepler" and phone-local
  do-not-disturb tiles.
- **Wake word (optional)** — hands-free activation with an openWakeWord model you import yourself.

## Install

1. On the phone, open [kepler-android.apk](https://github.com/trading-programmer/kepler/releases/latest/download/kepler-android.apk) (it comes with
   every [release](https://github.com/trading-programmer/kepler/releases)).
2. Android asks once whether your browser may install apps: the app is not in the Play Store.
3. Open it and scan the QR code from Kepler's Settings › Phone & remote ([Pair with your server](#pair-with-your-server)).

An update goes over the installed app and keeps its settings. The download is for 64-bit ARM phones, which nearly all of the
last years are; for another one, build it yourself. An app you built is signed with your own key: remove it before you
install the download, and pair again.

## Requirements

- Android 8.0 (API 26) or newer.
- A running Kepler server reachable from the phone, and its access token.
- To build it yourself: JDK 17 and the Android SDK (platform 35, build tools 35.0.0). Android Studio brings both.
- QR pairing uses Google's code scanner (Google Play services; no account or API key). On devices without Play
  services, enter the address and token by hand.

## Build

The build copies the avatar figure from `vscode-extension/media/avatar.js` and its sprite `mascot.webp`, so build
from a full checkout of the Kepler repository.

```sh
cd mobile/android
./gradlew assembleDebug          # app/build/outputs/apk/debug/app-debug.apk
./gradlew testDebugUnitTest      # JVM unit tests
```

On Windows use `gradlew.bat`. If Gradle cannot find the SDK, create `local.properties` (gitignored) with
`sdk.dir=<path to your Android SDK>`.

### Release signing

`./gradlew assembleRelease` produces an unsigned APK unless all four variables are set:

| Variable | Meaning |
| --- | --- |
| `KEPLER_KEYSTORE_PATH` | path to your keystore file |
| `KEPLER_KEYSTORE_PASSWORD` | keystore password |
| `KEPLER_KEY_ALIAS` | key alias |
| `KEPLER_KEY_PASSWORD` | key password |

Never commit a keystore; `*.jks` and `*.keystore` are gitignored.

## Pair with your server

On first launch the app asks for the server. Either:

1. **Scan the QR code** that the server's setup wizard shows (`kepler://pair?url=…&token=…`). Scanning it with the
   system camera opens the app with the fields filled in, too. Or
2. **Enter the address and token by hand**, e.g. `http://192.168.1.20:8081` and the token from the setup wizard.

Tap **Test connection** (it calls `GET /api/ping`), then **Save**.

### More than one Kepler

The app can be paired with several Keplers, a home one and a work one, say. Add another under Settings → Add a Kepler
(the same way: its QR code or address and token; the same address again only updates its token). The app is on
one of them: the voice, the deck and the wake word are its, and Teams and the Backlog show its own. The last tab wears its
face and its name. Hold it and the others unfold above it: drag to one and let go, or tap it; the tab you are on stays.
A double tap goes back to the one before. A number on the face counts what the others wrote meanwhile. The bar is the same
whichever Kepler the app is on: Teams and the Backlog are there when any of them has one.

The Sessions tab shows the sessions of all of them in one list, what needs you first. Each Kepler has its colour and a
line on top with its budgets and what is wrong there; a tap on it opens its sheet (the VPN, the numbers, its name on this
phone, only its sessions). A session of another Kepler opens its chat there, and New session asks which Kepler it is for.
One session of each can have its voice on at the same time: they speak one after the other, so give them different voices
(the panel at the model's name) and you hear which one it is. The microphone belongs to one of them at a time. A Kepler
that is asleep only takes its own sessions off the list; when it is the main one as the app opens, another one's page shows
the list until it is back. It works with every Kepler from this version on.

The others still bring their proactive messages and session questions as notifications, with their name; a tap opens the
app on that Kepler, and a question's answer buttons answer it where it came from.

### Reaching the server away from home

[Tailscale](https://tailscale.com) is the recommended way: install it on the server and the phone and use the
server's Tailscale address (`http://100.x.y.z:8081` or its `*.ts.net` name). A reverse proxy with HTTPS works as well.

Every request carries the token as a bearer token. Plain `http://` is therefore only accepted for private addresses
(localhost, `10/8`, `172.16/12`, `192.168/16`, link-local, Tailscale's `100.64/10` and `*.ts.net`, `fc00::/7`,
`*.local`, single-label LAN names); any other host needs `https://`. Android's network security config cannot express
IP ranges, so the app allows cleartext in general and enforces this rule itself when you save the server.

## Wake word (optional)

The app ships no wake-word model. To use one, import [openWakeWord](https://github.com/dscripka/openWakeWord) ONNX
files under Settings → Wake word:

- `melspectrogram.onnx` and `embedding_model.onnx`, openWakeWord's shared feature models,
- one model per wake word (one you trained, or a pre-trained one whose licence fits your use). A word is named by
  its file: `kepler.onnx` is "kepler". Tap a word to listen for it.

The files stay in the app's private storage. Once the feature models and a word are there, the ear button on the voice
tab starts the wake-word listener; a short beep confirms the wake word before you speak.

**Test** runs every imported word side by side and only counts, without beep or recording: *Say it* (say each word 20
times; the events are the hits) or *Background* (leave the phone where it lies while people talk; every event is a
false alarm). Each event keeps its peak score, so one run shows the counts at the thresholds 0.3, 0.5 and 0.7, with the
battery used; *Copy the results* gives them as text.

**Voice** teaches a word your voice, on the phone: say the word ten times, talk for a minute without it, then let the
room sound for a minute (music, the TV). A small check trained from that lets the word wake the app only when you say
it, not a TV or someone else. The recordings never leave the phone and only the check is kept; the test counts each
word with and without it.

## Permissions

| Permission | Why |
| --- | --- |
| `RECORD_AUDIO` | your voice questions, dictation in the orbit, hands-free with a session, a recording for a voice of your own, the optional wake word |
| `INTERNET`, `ACCESS_NETWORK_STATE` | talking to your server |
| `POST_NOTIFICATIONS` | proactive messages and session questions |
| `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MICROPHONE` | the wake-word listener, calls and hands-free keep the mic while the screen is off |
| `MODIFY_AUDIO_SETTINGS` | hands-free over the loudspeaker runs like a call, so the phone cancels the echo |
| `USE_FULL_SCREEN_INTENT` | urgent questions ring over the lock screen like a call |
| `FOREGROUND_SERVICE_SPECIAL_USE`, `RECEIVE_BOOT_COMPLETED`, `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` | *Messages at once*, when you turn it on: a connection held open to your server |
| `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `ACCESS_BACKGROUND_LOCATION` | *Where you are*, only once you turn it on for a Kepler ([Whereabouts](../../plugins/whereabouts/README.md)) |
| `WAKE_LOCK`, `VIBRATE` | background polling and haptic cues |

The app polls the server every 15–30 seconds while it is open and every 15 minutes in the background (Android's
WorkManager, only with a network). With *Messages at once* on, it holds a request open to each paired Kepler instead,
which answers as soon as there is something. Nothing is sent anywhere but your server; only where a Kepler may know the exact
place, the phone's own address service (Google's on most phones) is asked for the address. The token is kept in the app's private
storage and excluded from device backups.

## Licence

Apache License 2.0, like the rest of Kepler. The bundled fonts (IBM Plex Sans, JetBrains Mono, Space Grotesk) are
under the SIL Open Font License, and the speech detector the hands-free recordings use (Silero VAD,
`app/src/main/assets/silero_vad.onnx`) under the MIT License; their licence texts are in `app/src/main/assets/licenses/`.
