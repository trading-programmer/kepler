// Spotify: the player, the radio, playlists and podcasts (the Media station and the Music widget), the chat's music
// tools, and the syncs behind them.

export default async function activate(ctx) {
  const { getConfig } = await import("../../core/config.js");
  const { default: createSpotifyRouter } = await import("../../api/spotify.js");
  ctx.apiRouter((router) => router.use(createSpotifyRouter({ cfg: getConfig() })));

  const { default: spotifyTools } = await import("../../assistant/tools/spotify.js");
  const OUTWARD = new Set(["startSpotifyOnPhone", "spotifyControl", "playSpotify", "createSpotifyPlaylist", "updateSpotifyPlaylist"]);
  for (const t of spotifyTools) ctx.tool({ ...t, outward: OUTWARD.has(t.name) });

  const { music, musicPlays } = await import("../../integrations/spotify/voice.js");
  ctx.playing({ key: "spotify", label: () => "Spotify", playing: () => musicPlays(), pause: () => music("pause"), resume: () => music("play") });

  const oauth = await import("../../integrations/spotify/oauth.js");
  const connected = () => oauth.isConnected();
  // Signed in or not: Settings shows it and offers the sign-in. Spotify's consent works only once the owner's app lists
  // this server's redirect URI, so the line names it.
  ctx.account(() => (oauth.isConnected() ? { connected: true }
    : { connected: false, detail: `account not connected — your Spotify app must list ${oauth.redirectUri()} as a redirect URI`, connectUrl: "/api/spotify/connect" }));

  // Connected, and Spotify answers for the account.
  ctx.testConnection(async () => {
    if (!ctx.secret("SPOTIFY_CLIENT_ID") || !ctx.secret("SPOTIFY_CLIENT_SECRET")) return { ok: false, detail: "SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET are not set" };
    if (!(await connected())) return { ok: false, detail: "not connected yet: Connect Spotify (/api/spotify/connect)" };
    try {
      const me = await (await import("../../integrations/spotify/client.js")).getMe();
      return { ok: true, detail: `connected as ${me.display_name ?? me.id}${me.product && me.product !== "premium" ? " (no Premium: playback control is off)" : ""}` };
    } catch (e) {
      return { ok: false, detail: e.message };
    }
  });

  ctx.task({
    name: "spotify-sync",
    every: () => (getConfig().spotify?.syncIntervalMinutes ?? 60) * 60,
    delay: 30,
    run: async () => {
      if (!(await connected())) return;
      await (await import("../../integrations/spotify/sync.js")).runSync();
      // What became of the assistant's picks since: plays, saves, verdicts.
      await (await import("../../integrations/spotify/discover.js")).settleRecs();
    },
  });
  // Where the music plays, looked at also while no page shows it: the player Kepler goes on with later.
  ctx.task({
    name: "spotify-player",
    every: 120,
    delay: 20,
    run: async () => { if (await connected()) await (await import("../../integrations/spotify/playback.js")).getCurrentPlayback(); },
  });
  // The curators run on spotify.model (empty: the fast model): they wait on that model's provider's hold.
  const curatorModel = () => getConfig().spotify?.model || null;
  ctx.task({
    name: "music-radio",
    every: 60,
    delay: 30,
    requiresClaude: curatorModel,
    run: async () => {
      if (getConfig().spotify?.radio === false || !(await connected())) return;
      await (await import("../../integrations/spotify/radio.js")).radioTick();
    },
  });
  ctx.task({
    name: "podcast-sync",
    every: 30 * 60,
    delay: 45,
    run: async () => { if (await connected()) await (await import("../../integrations/spotify/podcasts.js")).syncPodcasts(); },
  });
  ctx.task({
    name: "podcast-suggest",
    every: 6 * 3600,
    delay: 15 * 60,
    requiresClaude: curatorModel,
    run: async () => {
      if (!(await connected())) return;
      const { roundDue, roundRunning, startRound } = await import("../../integrations/spotify/podcastSuggest.js");
      if (roundDue() && !roundRunning()) await startRound({}, { interactive: false });
    },
  });
}
