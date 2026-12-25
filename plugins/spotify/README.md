# Spotify

Music and podcasts in the orbit.

## What it does

- Shows what plays and controls it.
- Runs the assistant's own radio from your taste, and builds playlists on request.
- Starts Spotify on your phone when you say "play Spotify", also when the app is closed there: it goes on where it
  stopped. "Pause", "music on", "next song" and "song back" work there too. This needs Kepler's Android app with
  *Messages at once* on, and neither Premium nor a connected account.
- Follows your podcasts and shows when new episodes are out.

## What you need

- An app you create yourself in Spotify's developer dashboard (its client ID and secret, and Kepler's redirect URI — the setup steps name it).
- Then you connect your account once: **Connect** in Settings › Connections, on the Music widget or in the Media station.
- Spotify Premium to control playback.
- Optional: a Last.fm API key (Last.fm gives API accounts to Pro members only). The radio then also finds songs that listeners of your favourites play, song by song.

## Cost

Free to connect. Controlling playback (play, pause, skip, the radio) needs Spotify Premium; the radio's and the playlists' picks use model calls.
