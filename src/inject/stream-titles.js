// Runs in the page's MAIN world at document_start (top frame only). Collects the
// ORIGINAL stream title and the display name of each channel on Browse,
// category pages and the home page, for
// "Hide by title" and the streamer block button.
//
// Kick shows machine-translated titles on the livestream cards (with a "See
// original" button), and the original text is not in the DOM at all, only in
// the page's data. Two independent sources, both matched by the shape of the
// data rather than by fixed paths, so a renamed wrapper or field doesn't break
// them:
//  - JSON responses of Kick's livestream APIs (later pages of the list), and
//  - React props above rendered links to a channel (the server-rendered first
//    page, and anything the API hook misses).
// Any object with a string `title` and a channel slug (`channel.slug`,
// `channel_slug`, `slug`, or `channel.username`) counts. The display name is
// `channel.username` / `username` when present.
//
// The result is a slug -> [title, name] map posted to the isolated world
// (src/content/blocking.js). That script looks a title up by the card's own
// cover link, so a recycled card node can never be matched with a stale title.
(() => {
  if (window.top !== window || window.__kickToolsStreamTitles) return;
  window.__kickToolsStreamTitles = true;

  const kt = window.__kickTools; // shared fetch hook, settings and route changes (common.js)
  const MSG_SOURCE = "kick-tools";
  const MAX_TITLES = 3000;
  // Pages with livestream cards: Browse › Livestreams, category pages, home page.
  const BROWSE_PATH = /^\/(?:browse\/?|category\/[^/]+\/?)?$/;

  const titles = new Map(); // lowercase slug -> [original title, display name]
  const pending = new Map();
  let flushTimer = null;
  let scanTimer = null;

  const post = (entries) =>
    window.postMessage({ source: MSG_SOURCE, dir: "to-bridge", type: "stream-titles", titles: entries }, "*");

  const flush = () => {
    flushTimer = null;
    if (!pending.size) return;
    post([...pending]);
    pending.clear();
  };

  const record = (slug, title, name) => {
    if (!slug || typeof title !== "string" || !title.trim()) return;
    const prev = titles.get(slug);
    if (prev && prev[0] === title && prev[1] === name) return;
    const value = [title, name];
    titles.delete(slug);
    titles.set(slug, value);
    while (titles.size > MAX_TITLES) titles.delete(titles.keys().next().value);
    pending.set(slug, value);
    if (!flushTimer) flushTimer = setTimeout(flush, 0);
  };

  const isObject = (v) => !!v && typeof v === "object";
  const slugOf = (o) => {
    const c = isObject(o.channel) ? o.channel : null;
    const v = c?.slug || o.channel_slug || o.slug || c?.username;
    return typeof v === "string" ? v.toLowerCase() : "";
  };
  const nameOf = (o) => {
    const v = (isObject(o.channel) && (o.channel.username || o.channel.display_name)) || o.username || o.channel_username;
    return typeof v === "string" ? v.trim() : "";
  };
  // An object that looks like a livestream: { title: "...", channel: { slug } }.
  const streamSlug = (o) => (isObject(o) && typeof o.title === "string" ? slugOf(o) : "");
  const recordStream = (slug, o) => record(slug, o.title, nameOf(o));

  // JSON from the API: walk it and take every livestream-shaped object.
  const collect = (value, depth = 0, budget = { n: 20000 }) => {
    if (!isObject(value) || depth > 8 || --budget.n < 0) return;
    if (Array.isArray(value)) {
      for (const item of value) collect(item, depth + 1, budget);
      return;
    }
    const slug = streamSlug(value);
    if (slug) recordStream(slug, value);
    for (const key in value) if (isObject(value[key])) collect(value[key], depth + 1, budget);
  };

  // Not gated on the current path: Next.js may fetch the browse data before the
  // URL changes. The response is returned untouched; the copy is read on the side.
  kt.fetchHook({
    match: (url) => !!url && /(^|\.)kick\.com$/.test(url.hostname) && /livestream/i.test(url.pathname),
    async run(next) {
      const response = await next();
      try {
        if (response.ok) response.clone().json().then((body) => collect(body)).catch(() => {});
      } catch {}
      return response;
    },
  });

  // React props: from a link to "/<slug>", walk up the component tree and look
  // (two levels deep) for a livestream object of that same slug. Both the fiber
  // and its alternate are checked, because a DOM node may point at either one.
  const fiberOf = (el) => {
    for (const key in el) {
      if (key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$")) return el[key];
    }
    return null;
  };
  const findStream = (props, slug, depth = 0) => {
    if (!isObject(props) || depth > 2) return null;
    if (streamSlug(props) === slug) return props;
    for (const key in props) {
      if (key === "children" || key.startsWith("_")) continue;
      let v;
      try {
        v = props[key];
      } catch {
        continue;
      }
      if (!isObject(v) || Array.isArray(v) || v.nodeType || v.$$typeof) continue;
      const hit = findStream(v, slug, depth + 1);
      if (hit != null) return hit;
    }
    return null;
  };
  const linkSlug = (a) => {
    const parts = (a.getAttribute("href") || "").split(/[?#]/)[0].split("/").filter(Boolean);
    return parts.length === 1 && a.getAttribute("href").startsWith("/") ? parts[0].toLowerCase() : "";
  };

  // Only the two settings that use the collected data need it: "Hide by title"
  // and the streamer block (which matches by display name). Unknown settings
  // (before the bridge answers) count as wanted, as before.
  const wantedBy = (s) => !s || !!(s.blockTitles || s.blockStreamers);
  const wanted = () => wantedBy(kt.settings());

  // anchor -> href it was processed with. A hydrated anchor keeps its fiber and
  // its href, so there is nothing new to learn from walking it again; a changed
  // href (recycled node) is looked at again. An anchor without a fiber is not
  // hydrated yet and stays unmarked, so a later scan retries it.
  const processed = new WeakMap();

  const scan = () => {
    scanTimer = null;
    if (!BROWSE_PATH.test(location.pathname) || !wanted()) return;
    const done = new Set();
    for (const a of document.querySelectorAll('a[href^="/"]')) {
      const href = a.getAttribute("href");
      if (processed.get(a) === href) continue;
      const slug = linkSlug(a);
      if (!slug) {
        processed.set(a, href); // not a channel link: only its href decides that
        continue;
      }
      if (done.has(slug)) {
        processed.set(a, href); // this channel's data was already taken this scan
        continue;
      }
      const fiber = fiberOf(a);
      if (!fiber) continue;
      for (let f = fiber, i = 0; f && i < 15; f = f.return, i++) {
        const stream = findStream(f.memoizedProps, slug) ?? findStream(f.alternate?.memoizedProps, slug);
        if (stream) {
          recordStream(slug, stream);
          done.add(slug);
          break;
        }
      }
      processed.set(a, href);
    }
  };
  const scheduleScan = () => {
    if (!scanTimer && BROWSE_PATH.test(location.pathname) && wanted()) scanTimer = setTimeout(scan, 100);
  };

  // The observer watches the whole document, so it is only connected while it
  // can matter: on pages with stream cards and while a setting uses the data. Without the
  // Navigation API we can't see route changes, so it stays connected as before.
  // The home page's featured carousel has a live chat; its mutations are not cards.
  const mo = new MutationObserver((records) => {
    if (scanTimer) return;
    const relevant = records.some((rec) => {
      const el = rec.target.nodeType === Node.ELEMENT_NODE ? rec.target : rec.target.parentElement;
      return !el?.closest('[data-testid="carousel"],#chatroom-messages');
    });
    if (relevant) scheduleScan();
  });
  let connected = false;
  let routeAware = false;
  const sync = () => {
    const want = routeAware ? BROWSE_PATH.test(location.pathname) && wanted() : true;
    if (want === connected) return;
    connected = want;
    if (want) {
      mo.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["href"],
      });
      scheduleScan();
    } else {
      mo.disconnect();
      clearTimeout(scanTimer);
      scanTimer = null;
    }
  };
  routeAware = kt.onRouteChange(sync);
  sync();

  const onSettings = (next, prev) => {
    sync();
    // A setting that needs the data was just turned on: collect it now.
    if (prev && wantedBy(next) && !wantedBy(prev)) scheduleScan();
  };
  kt.onSettings(onSettings);
  // Settings that arrived before this script was injected.
  if (kt.settings()) onSettings(kt.settings(), null);

  // blocking.js asks once it is listening, in case our first post came earlier.
  window.addEventListener("message", (e) => {
    const d = e.data;
    if (e.source !== window || !d || d.source !== MSG_SOURCE || d.dir !== "to-page" || d.type !== "stream-titles-request") return;
    scheduleScan();
    if (titles.size) post([...titles]);
  });
})();
