// Fast stream switching.
//
// Kick's player waits for its ad SDKs before it asks for a stream. Each SDK
// loader first looks for an existing <script src="..."> for its SDK and waits
// for that tag's load/error event; only when there is none does it add a new
// tag. When an ad blocker blocks an SDK, the failed tag stays in the page, so
// the next attempt finds that dead tag, waits for an event that never comes
// and runs into the loader's timeout.
//
// The Open Measurement + Datazoom (4 s each) and IMA (6 s) checks run once per
// page; the Google PAL nonce (2 s) is fetched again for every stream, so with
// an ad blocker every channel switch would wait for it.
//
// We remove an SDK <script> as soon as it fails. The next attempt then creates
// a fresh tag, which fails right away, and the player goes on without waiting.
// Without an ad blocker the scripts load normally and nothing is removed.
(() => {
  // IMA + PAL (imasdk.googleapis.com), Datazoom (/datazoom/), Open Measurement (/om/).
  const AD_SDK_SRC = /^https:\/\/(imasdk\.googleapis\.com\/|([a-z0-9-]+\.)?kick\.com\/(datazoom|om)\/)/;

  let enabled = KT_DEFAULT_SETTINGS.fastStreamSwitch;

  // Resource errors don't bubble, but a capturing listener on window sees them.
  window.addEventListener(
    "error",
    (e) => {
      const el = e.target;
      if (!enabled || !(el instanceof HTMLScriptElement) || !AD_SDK_SRC.test(el.src)) return;
      // Let Kick's own error handler on the tag run first.
      setTimeout(() => el.remove(), 0);
    },
    true
  );

  ktOnSettings((s) => {
    enabled = !!s.fastStreamSwitch;
  });
})();
