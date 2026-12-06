# Kepler for Android

The Android companion for a self-hosted Kepler server. It talks to your own server directly —
no cloud relay, no push service, no account.

## What it does

- **Voice** — tap the mic, talk, and Kepler answers aloud; or type. The conversation stays on screen as a chat, with
  the steps Kepler takes while it works, and picks up what you said on the PC. A photo from the camera, pictures or any
  file go along with a message (the + beside the field, or Android's Share from another app); files need the
  assistant session on the server (`assistant.session.enabled`).
- **Orbit** — the server's orbit page (sessions, on-call, Teams, backlog) in the app, with the phone's own
  speech recognition for dictation and the photo picker for attachments.
- **Notifications** — things the server brings up on its own, and open questions from your coding sessions (answer
  them straight from the notification; urgent ones ring like a call and turn into a hands-free conversation).
- **Knowledge training** — swipe through the server's open fact checks (Settings → Knowledge training); answers wait
  on the phone while the server is out of reach.
- **Desk display** — while charging, a clock with your next meeting and mails that need you.
- **Widget and Quick Settings tiles** — next meeting plus a mic button; "talk to Kepler" and phone-local
  do-not-disturb tiles.
- **Wake word (optional)** — hands-free activation with an openWakeWord model you import yourself.

## Requirements

- Android 8.0 (API 26) or newer.
- A running Kepler server reachable from the phone, and its access token.
- To build: JDK 17 and the Android SDK (platform 35, build tools 35.0.0). Android Studio brings both.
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

Tap **Test connection** (it calls `GET /api/ping`), then **Save**. You can change the server later under Settings.

### Reaching the server away from home

[Tailscale](https://tailscale.com) is the recommended way: install it on the server and the phone and use the
server's Tailscale address (`http://100.x.y.z:8081` or its `*.ts.net` name). A reverse proxy with HTTPS works as well.

Every request carries the token as a bearer token. Plain `http://` is therefore only accepted for private addresses
(localhost, `10/8`, `172.16/12`, `192.168/16`, link-local, Tailscale's `100.64/10` and `*.ts.net`, `fc00::/7`,
`*.local`, single-label LAN names); any other host needs `https://`. Android's network security config cannot express
IP ranges, so the app allows cleartext in general and enforces this rule itself when you save the server.

## Wake word (optional)

The app ships no wake-word model. To use one, import three [openWakeWord](https://github.com/dscripka/openWakeWord)
ONNX files under Settings → Wake word:

- a wake-word model (one you trained, or a pre-trained one whose licence fits your use),
- `melspectrogram.onnx` and `embedding_model.onnx`, openWakeWord's shared feature models.

The files stay in the app's private storage. Once all three are there, the ear button on the voice tab starts the
wake-word listener; a short beep confirms the wake word before you speak.

## Permissions

| Permission | Why |
| --- | --- |
| `RECORD_AUDIO` | your voice questions, dictation in the orbit, the optional wake word |
| `INTERNET`, `ACCESS_NETWORK_STATE` | talking to your server |
| `POST_NOTIFICATIONS` | proactive messages and session questions |
| `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MICROPHONE` | the wake-word listener and calls keep the mic while the screen is off |
| `USE_FULL_SCREEN_INTENT` | urgent questions ring over the lock screen like a call |
| `WAKE_LOCK`, `VIBRATE` | background polling and haptic cues |

The app polls the server every 15–30 seconds while it is open and every 15 minutes in the background (Android's
WorkManager, only with a network). Nothing is sent anywhere but your server. The token is kept in the app's private
storage and excluded from device backups.

## Licence

Apache License 2.0, like the rest of Kepler. The bundled fonts (IBM Plex Sans, JetBrains Mono, Space Grotesk) are
under the SIL Open Font License; their licence texts are in `app/src/main/assets/licenses/`.
