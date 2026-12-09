// Shared by the content scripts, the popup and the options page. Add new
// feature flags here. These are also the defaults of a fresh install. On a
// fresh install the Player toggles (quality lock, keep quality in background,
// turbo switching, ad blocker) and the Following ones stay off; the chat and
// block toggles are on.
const KT_DEFAULT_SETTINGS = {
  qualityLock: false,
  keepQualityInBackground: false, // stop Kick's quality drop after 60 s in a hidden tab
  fastStreamSwitch: false,
  blockAds: false, // ad-free playback token + no IMA pre/post-rolls
  expandFollowing: false,
  hideOfflineFollowing: false, // only applies while expandFollowing is on
  autoAcceptChatRules: true,
  keepDeletedMessages: true,
  showBanNotices: true, // "<mod> timed out <user> for 30 minutes" lines, only with keepDeletedMessages
  blockCategories: true,
  blockedCategories: [], // names as the user typed them
  showBlockButtons: true, // × on each category card, only while blockCategories is on
  keepFollowedInBlockedCategories: true, // followed streamers stay visible in blocked categories
  blockStreamers: true,
  blockedStreamers: [], // names as the user typed them
  showStreamerBlockButtons: true, // × on each stream card, only while blockStreamers is on
  blockTitles: true,
  blockedTitleWords: [], // words/phrases as the user typed them, matched anywhere in a stream title
};

// Block-list matching key: "Just Chatting", "just chatting" and the slug
// "just-chatting" all become "justchatting", so matching ignores case, spaces
// and punctuation. Same for streamer names vs. channel slugs.
const ktNormalize = (s) =>
  String(s ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/ı/g, "i") // dotless i has no decomposition: "Barış" must match "baris"
    .replace(/[^a-z0-9]+/g, "");

// Title-word matching key. Unlike ktNormalize it keeps spaces, punctuation and
// letters outside a-z (so Turkish words survive), and only folds case and
// accents: "KUMAR", "Kumar" and "kumar" match, and so do "ÇIKIŞ" / "cikis"
// (İ/I/ı all become i).
const ktFoldTitle = (s) =>
  String(s ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/ı/g, "i")
    .replace(/\s+/g, " ")
    .trim();

// Duplicate/empty check for a block list, by settings key.
const ktListNormalizer = (key) => (key === "blockedTitleWords" ? ktFoldTitle : ktNormalize);

// Known keys only: settings of removed features (e.g. an old unlockSubVideos)
// are dropped instead of being carried into new writes and backups.
const ktWithDefaults = (stored) => {
  const out = {};
  for (const key of Object.keys(KT_DEFAULT_SETTINGS)) {
    out[key] = stored && key in stored ? stored[key] : KT_DEFAULT_SETTINGS[key];
  }
  return out;
};

const ktGetSettings = async () => {
  const { settings } = await chrome.storage.local.get("settings");
  return ktWithDefaults(settings);
};

// One storage read and one storage.onChanged listener shared by every content
// script in a frame. fn(settings) runs once the settings are loaded and again
// after every change, with the new value taken from the change itself (no
// re-read). Listeners must not mutate the object they get.
const ktOnSettings = (() => {
  const fns = [];
  let current = null;
  let started = false;
  const call = (fn) => {
    try {
      fn(current);
    } catch (e) {
      console.error("[My'Kick]", e);
    }
  };
  const start = () => {
    started = true;
    ktGetSettings()
      .then((s) => {
        if (current) return; // a change event already delivered newer settings
        current = s;
        for (const fn of fns) call(fn);
      })
      .catch(() => {});
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes.settings) return;
      current = ktWithDefaults(changes.settings.newValue);
      for (const fn of fns) call(fn);
    });
  };
  return (fn) => {
    fns.push(fn);
    if (!started) start();
    else if (current) call(fn);
  };
})();

// Calls fn() after the page path changes without a page load (Kick is a
// single-page app). Returns false when the browser can't report those
// changes, so the caller should keep watching the whole page instead.
const ktOnRouteChange = (fn) => {
  if (typeof navigation === "undefined" || !navigation?.addEventListener) return false;
  let last = location.pathname;
  const check = () => {
    if (location.pathname === last) return;
    last = location.pathname;
    fn();
  };
  navigation.addEventListener("currententrychange", check);
  window.addEventListener("popstate", check);
  return true;
};

// Kick's API wants the session_token cookie as a Bearer token.
const ktSessionToken = () => {
  const m = document.cookie.match(/(?:^|;\s*)session_token=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : "";
};

const ktSetSetting = async (key, value) => {
  const settings = await ktGetSettings();
  settings[key] = value;
  await chrome.storage.local.set({ settings });
  return settings;
};
