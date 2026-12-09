// Ad blocker (blockAds).
//
// Runs in the page's MAIN world at document_start, after common.js.
//
// Kick's live ads are server-side: Amazon IVS stitches 30 s mid-rolls
// (SCTE-35 "IVS1:midroll", every 30 minutes) into the stream itself, so no ad
// request can be blocked and the ad plays in the normal player. Whether a
// viewer gets them is decided by the playback token. The player asks for it
// with POST web.kick.com/api/v1/stream/<id>/playback, sending its name in
// video_player.player.player_name:
//   "web"              -> token with aws:ads-player-params (+ ads config and
//                         reporting claims), so IVS inserts the ad breaks
//   "embedded_player"  -> token with aws:ads-opt-out, the same stream without
//                         ad breaks (what player.kick.com embeds get)
// While the setting is on we send "embedded_player". Everything else in the
// request and the response stays as is: same stream, qualities, DVR and VOD.
//
// Kick also has a client-side Google IMA player for pre-/post-roll video ads
// (post-roll when a stream ends). The page asks it for an ad with document
// events; we swallow those before Kick's own listeners see them.
(() => {
  if (window.__kickToolsAdBlock) return;
  window.__kickToolsAdBlock = true;

  const kt = window.__kickTools; // shared fetch hook + settings (common.js)
  const PLAYBACK_PATH = /^\/api\/v1\/stream\/[^/]+\/playback$/;
  const AD_FREE_PLAYER = "embedded_player";

  const enabled = () => !!kt.settings()?.blockAds;

  kt.fetchHook({
    match: (url, init) =>
      !!url &&
      url.hostname === "web.kick.com" &&
      PLAYBACK_PATH.test(url.pathname) &&
      String(init?.method || "").toUpperCase() === "POST" &&
      typeof init?.body === "string",
    async run(next, url, input, init) {
      await kt.settingsReady();
      if (!enabled()) return next();
      let body;
      try {
        body = JSON.parse(init.body);
      } catch {
        return next();
      }
      const player = body?.video_player?.player;
      if (!player || typeof player !== "object" || player.player_name === AD_FREE_PLAYER) return next();
      player.player_name = AD_FREE_PLAYER;
      return next(input, { ...init, body: JSON.stringify(body) });
    },
  });

  // Client-side IMA ads. The event names are Kick's ("app:trigger-preroll"
  // etc.); the IMA component only listens on document, so a capturing listener
  // there, registered before Kick's bundles load, runs first.
  const PREROLL = "app:trigger-preroll";
  const POSTROLL = "app:trigger-postroll";
  for (const type of [PREROLL, POSTROLL]) {
    document.addEventListener(
      type,
      (e) => {
        if (!enabled()) return;
        e.stopImmediatePropagation();
        // Whatever waits for the pre-roll gets the "done, start the stream"
        // signal the IMA component sends after an ad (or a failed one).
        if (type === PREROLL) document.dispatchEvent(new CustomEvent("ima:preroll-resolved", { detail: {} }));
      },
      true
    );
  }
})();
