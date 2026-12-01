// Block lists on the Browse pages.
//
// Browse > Categories (/browse/categories)
//   Prefer the card testid, with image/category-link + heading fallbacks when
//   Kick changes its markup. No layout classes or fixed tag names are needed.
//   Tag chips (/browse?tags=...) are ignored: only the card's own category counts.
//
// Browse > Livestreams (/browse)
//   Card: div[data-testid="livestream-results-card"], cover link
//   a[data-testid="media-card-thumbnail"][href="/<channel slug>"], streamer
//   display name in the avatar's alt, category in a[href^="/category/"], stream
//   title in the last a[title][href="/<slug>"] below the cover (the first one is
//   the channel name) and in the cover image's alt.
//   Hidden when the streamer is blocked, when its category is blocked (while
//   "Block categories" is on), or when its title contains a blocked word (while
//   "Hide by title" is on; case- and accent-insensitive, see ktFoldTitle). With
//   "Keep followed streamers" on, channels the user follows are not hidden for
//   their category or title (an explicit streamer block still wins). The follow
//   list comes from src/content/follows.js.
//
// Both kinds get an optional × button on the cover that adds the card's
// category / streamer to the matching list.
(() => {
  if (window.top !== window) return;

  const BLOCKED_ATTR = "data-kt-blocked";
  const BUTTON_CLASS = "kt-block-btn";
  const POSITION_ATTR = "data-kt-block-position";
  const CATEGORY_ROOT = '[data-testid="category-card-root"]';
  const CATEGORY_HEADING = 'h1,h2,h3,h4,h5,h6,[role="heading"]';
  const CATEGORY_NAME = '[data-testid^="category-"]:not([data-testid="category-card-root"])';

  let s = null; // settings, null until loaded
  let blockedCategories = new Set();
  let blockedStreamers = new Set();
  let blockedTitleWords = []; // folded with ktFoldTitle
  let followed = null; // Set of normalized slugs/names, null until known
  let followedFrom = null; // the ktFollows list `followed` was built from
  let scheduled = null;
  const pendingBlocks = { blockedCategories: new Set(), blockedStreamers: new Set() };
  const observedBadges = new Set();
  const badgeResizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(() => schedule()) : null;

  const keysOf = (...values) => values.map(ktNormalize).filter(Boolean);
  const text = (el) => el?.textContent.trim() || "";
  // "/eray" -> "eray"
  const channelSlug = (a) => a?.getAttribute("href")?.split(/[/?#]/)[1] || "";
  // "/category/just-chatting" -> "just-chatting"
  const categorySlug = (a) => {
    try {
      const url = new URL(a.getAttribute("href"), location.href);
      const match = url.pathname.match(/^\/category\/([^/]+)\/?$/);
      return url.origin === location.origin && match ? decodeURIComponent(match[1]) : "";
    } catch {
      return "";
    }
  };
  const categoryLinks = (card) =>
    [card, ...card.querySelectorAll("a[href]")].filter((el) => el.matches("a[href]") && categorySlug(el));
  const categoryViewerBadge = (card) => {
    const cover = categoryLinks(card).find((a) => a.getAttribute("aria-hidden") !== "true" && a.querySelector("img,picture"));
    if (!cover) return null;
    return cover.querySelector('[data-testid="live-status-dot"]')?.parentElement ||
      [...cover.querySelectorAll("[title]")].find((el) => /^\d[\d,.\s]*$/.test(el.title))?.parentElement ||
      [...cover.querySelectorAll("[data-nosnippet]")].find((el) => /\d/.test(text(el))) || null;
  };

  const findCategoryCards = () => {
    const cards = new Set(document.querySelectorAll(CATEGORY_ROOT));
    if (!categoryCard.path.test(location.pathname)) return cards;
    // Start at artwork links, not tag chips or category links in navigation.
    // Stop before a container spans different categories so we never hide the
    // entire catalog. The explicit testid remains a cheap preferred path.
    for (const link of document.querySelectorAll('a[href*="/category/"]')) {
      const slug = categorySlug(link);
      if (!slug || !link.querySelector("img,picture") || link.closest(CATEGORY_ROOT)) continue;
      let card = link;
      if (!link.querySelector(`${CATEGORY_HEADING},${CATEGORY_NAME}`)) {
        for (let parent = link.parentElement; parent; parent = parent.parentElement) {
          if (parent.matches('body,main,nav,header,footer,[role="main"],[role="navigation"]')) break;
          const links = categoryLinks(parent);
          if (links.some((a) => categorySlug(a) !== slug)) break;
          if (parent.querySelector(`${CATEGORY_HEADING},${CATEGORY_NAME}`) ||
              parent.matches('article,li,[role="listitem"]') ||
              links.some((a) => a !== link && text(a))) {
            card = parent;
            break;
          }
        }
      }
      cards.add(card);
    }
    return cards;
  };

  const categoryCard = {
    path: /^\/browse\/categories\/?$/,
    cards: findCategoryCards,
    // Share the viewer badge's transformed panel so both controls stay aligned
    // through Kick's hover tilt. Never use the aria-hidden background link.
    buttonHost: (card) => categoryViewerBadge(card)?.parentElement || card,
    placeButton(card, btn) {
      const badge = categoryViewerBadge(card);
      if (badge && !observedBadges.has(badge)) {
        observedBadges.add(badge);
        badgeResizeObserver?.observe(badge);
      }
      const css = badge && getComputedStyle(badge);
      // SSR/hydration can insert the badge before Kick's stylesheet arrives.
      // Keep a new button detached until the real badge layout is available.
      // CSS insets stay correct even while a hidden card has zero offsets.
      if (badge && (css.position !== "absolute" || css.top === "auto" ||
          css.left === "auto" || !(parseFloat(css.height) > 0))) return false;
      btn.style.top = css?.top || "6px";
      btn.style.right = css?.left || "6px";
      btn.style.width = btn.style.height = css?.height || "20px";
      return true;
    },
    name(card) {
      const heading = text(card.querySelector(CATEGORY_HEADING));
      if (heading) return heading;
      const el = card.querySelector(CATEGORY_NAME);
      if (el) return text(el) || (el.getAttribute("data-testid") || "").slice("category-".length).trim();
      const links = categoryLinks(card);
      for (const link of links) {
        const name = link.querySelector('img[alt]:not([alt=""])')?.getAttribute("alt")?.trim() ||
          link.getAttribute("title")?.trim() || link.getAttribute("aria-label")?.trim();
        if (name) return name;
      }
      return links.map(text).find(Boolean) || categorySlug(links[0]);
    },
    keys(card) {
      return keysOf(this.name(card), ...categoryLinks(card).map(categorySlug));
    },
    isBlocked(card) {
      return !!s.blockCategories && this.keys(card).some((k) => blockedCategories.has(k));
    },
    showButton: () => !!s.blockCategories && !!s.showBlockButtons,
    listKey: "blockedCategories",
  };

  const streamCard = {
    path: /^\/browse\/?$/,
    cards: () => document.querySelectorAll('div[data-testid="livestream-results-card"]'),
    cover: 'a[data-testid="media-card-thumbnail"]',
    buttonHost(card) { return card.querySelector(this.cover); },
    name(card) {
      const slug = channelSlug(card.querySelector(this.cover));
      // The cover link has the same href, but its image alt is the stream title.
      const avatar = card.querySelector(`a[href="/${CSS.escape(slug)}"]:not(${this.cover}) img[alt]`);
      return avatar?.getAttribute("alt").trim() || slug;
    },
    keys(card) {
      return keysOf(this.name(card), channelSlug(card.querySelector(this.cover)));
    },
    categoryKeys(card) {
      const link = card.querySelector('a[href^="/category/"]');
      return keysOf(text(link), categorySlug(link));
    },
    title(card) {
      const cover = card.querySelector(this.cover);
      const links = card.querySelectorAll(`a[title][href="/${CSS.escape(channelSlug(cover))}"]:not(${this.cover})`);
      if (links.length > 1) return links[links.length - 1].title;
      return cover?.querySelector('img[alt]:not([alt=""])')?.alt || "";
    },
    hasBlockedTitle(card) {
      if (!s.blockTitles || !blockedTitleWords.length) return false;
      const title = ktFoldTitle(this.title(card));
      return !!title && blockedTitleWords.some((w) => title.includes(w));
    },
    isBlocked(card) {
      const keys = this.keys(card);
      if (s.blockStreamers && keys.some((k) => blockedStreamers.has(k))) return true;
      const byCategory = s.blockCategories && this.categoryKeys(card).some((k) => blockedCategories.has(k));
      if (!byCategory && !this.hasBlockedTitle(card)) return false;
      if (!s.keepFollowedInBlockedCategories) return true;
      // Until the follow list has loaded we can't tell, so keep the card hidden.
      return !followed || !keys.some((k) => followed.has(k));
    },
    showButton: () => !!s.blockStreamers && !!s.showStreamerBlockButtons,
    listKey: "blockedStreamers",
  };

  const KINDS = [categoryCard, streamCard];

  const style = document.createElement("style");
  style.textContent = `
    [${BLOCKED_ATTR}] { display: none !important; }
    [${POSITION_ATTR}] { position: relative !important; }
    .${BUTTON_CLASS} {
      position: absolute;
      top: 6px;
      right: 6px;
      z-index: 50;
      display: grid;
      place-items: center;
      width: 24px;
      height: 24px;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: rgba(11, 14, 15, 0.75);
      color: #fff;
      cursor: pointer;
      opacity: 0.7;
      transition: opacity 0.15s, background 0.15s, transform 0.1s;
    }
    .${BUTTON_CLASS}:hover { opacity: 1; background: #e5484d; }
    .${BUTTON_CLASS}:focus-visible { opacity: 1; outline: 2px solid #53fc18; outline-offset: 2px; }
    .${BUTTON_CLASS}:active { transform: scale(0.92); }
    .${BUTTON_CLASS} svg { width: 12px; height: 12px; pointer-events: none; }
  `;
  (document.head || document.documentElement).appendChild(style);

  // Writes are serialized through this chain: two quick clicks would otherwise
  // both read the old list and the second would overwrite the first, dropping
  // an entry. The .catch keeps the chain alive (and swallows the rejection) if
  // a write fails, e.g. "Extension context invalidated" after a reload.
  let writeQueue = Promise.resolve();
  const addToList = (listKey, name) => {
    const key = ktNormalize(name);
    if (!key) return writeQueue;
    if (pendingBlocks[listKey].has(key)) return writeQueue;
    pendingBlocks[listKey].add(key);
    // Any DOM/settings refresh before storage.set completes must keep this
    // card hidden, rather than briefly restoring it and shifting the grid twice.
    (listKey === "blockedCategories" ? blockedCategories : blockedStreamers).add(key);
    writeQueue = writeQueue
      .then(async () => {
        const list = (await ktGetSettings())[listKey] || [];
        if (!list.some((n) => ktNormalize(n) === key)) await ktSetSetting(listKey, [...list, name]);
      })
      .then(async () => {
        const settings = await ktGetSettings();
        pendingBlocks[listKey].delete(key);
        applySettings(settings);
      })
      .catch(async () => {
        pendingBlocks[listKey].delete(key);
        await ktGetSettings().then(applySettings).catch(() => {});
      });
    return writeQueue;
  };

  const makeButton = (kind, card) => {
    const name = kind.name(card);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = BUTTON_CLASS;
    btn.title = `Block ${name}`;
    btn.setAttribute("aria-label", btn.title);
    btn.innerHTML =
      '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">' +
      '<path d="M2 2l8 8M10 2l-8 8"/></svg>';
    // A fallback card (or a stream cover) may itself be a link. Never let the
    // click navigate or reach Kick's delegated handlers.
    const stop = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };
    btn.addEventListener("pointerdown", stop);
    btn.addEventListener("mousedown", stop);
    btn.addEventListener("click", (e) => {
      stop(e);
      addToList(kind.listKey, kind.name(card));
      card.toggleAttribute(BLOCKED_ATTR, true); // hide right away, including during pending writes
    });
    return btn;
  };

  // Uses whatever list ktFollows has right now (the stored copy at page load),
  // so followed channels are never hidden first and shown later. get() also
  // starts a background refresh when the list is old, or the first fetch if
  // there is none yet; onChange() below re-runs update when it lands.
  const syncFollows = () => {
    const list = ktFollows.peek();
    if (list && list !== followedFrom) {
      followed = new Set(keysOf(...list.flatMap((c) => [c.channel_slug, c.user_username])));
      followedFrom = list;
    }
    ktFollows.get().then((fresh) => fresh !== followedFrom && schedule());
  };
  ktFollows.onChange(() => schedule());

  const update = () => {
    scheduled = null;
    for (const badge of observedBadges) {
      if (!badge.isConnected) {
        badgeResizeObserver?.unobserve(badge);
        observedBadges.delete(badge);
      }
    }
    if (!s) return;
    if (
      streamCard.path.test(location.pathname) &&
      (s.blockCategories || s.blockTitles) &&
      s.keepFollowedInBlockedCategories
    ) {
      syncFollows();
    }
    for (const kind of KINDS) {
      const onPage = kind.path.test(location.pathname);
      const buttons = onPage && kind.showButton();
      for (const card of kind.cards()) {
        card.toggleAttribute(BLOCKED_ATTR, onPage && kind.isBlocked(card));
        const host = kind.buttonHost(card);
        const existing = [...card.querySelectorAll(`.${BUTTON_CLASS}`)];
        const name = kind.name(card);
        if (buttons && host && name) {
          const btn = existing.shift() || makeButton(kind, card);
          if (getComputedStyle(host).position === "static") host.setAttribute(POSITION_ATTR, "");
          // Size/position a new button before inserting it: its first painted
          // frame must already match the viewer badge, not the generic 24px CSS.
          if (!kind.placeButton || kind.placeButton(card, btn)) {
            if (btn.parentElement !== host) host.appendChild(btn);
          } else {
            btn.remove();
          }
          const label = `Block ${name}`;
          if (btn.title !== label) btn.title = label;
          if (btn.getAttribute("aria-label") !== label) btn.setAttribute("aria-label", label);
        }
        for (const btn of existing) btn.remove();
      }
    }
  };

  const schedule = () => {
    if (!scheduled) scheduled = setTimeout(update, 50);
  };

  // More cards load while scrolling, and Kick navigates without page loads.
  // Elsewhere (channel pages with a busy chat) there is nothing to do; the
  // cards and our buttons unmount with the Browse page itself.
  const onBrowsePage = () => KINDS.some((kind) => kind.path.test(location.pathname));
  new MutationObserver(() => onBrowsePage() && schedule()).observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["href", "alt", "title", "aria-label", "data-testid"],
  });
  document.addEventListener("load", (e) => {
    if (onBrowsePage() && e.target instanceof HTMLLinkElement && e.target.relList.contains("stylesheet")) schedule();
  }, true);
  window.addEventListener("resize", () => onBrowsePage() && schedule(), { passive: true });

  const applySettings = (next) => {
    s = next;
    blockedCategories = new Set([...keysOf(...(s.blockedCategories || [])), ...pendingBlocks.blockedCategories]);
    blockedStreamers = new Set([...keysOf(...(s.blockedStreamers || [])), ...pendingBlocks.blockedStreamers]);
    blockedTitleWords = (s.blockedTitleWords || []).map(ktFoldTitle).filter(Boolean);
    schedule();
  };

  // Don't decide anything before the stored follow list has been read.
  Promise.all([ktGetSettings(), ktFollows.ready]).then(([settings]) => applySettings(settings));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.settings) ktGetSettings().then(applySettings);
  });
})();
