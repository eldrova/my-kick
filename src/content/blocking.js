// Block lists on the Browse pages, category pages and the home page.
//
// Category cards: Browse > Categories (/browse/categories) and the home page's
// "Categories For You" (/)
//   Prefer the card testid, with image/category-link + heading fallbacks when
//   Kick changes its markup. No layout classes or fixed tag names are needed.
//   Tag chips (/browse?tags=...) are ignored: only the card's own category counts.
//   Home page cards are <button>s named by span[data-testid="category-<name>"].
//
// Stream cards: Browse > Livestreams (/browse), category pages
// (/category/<slug>) and the home page (/), all with the same card markup
////   Card: div[data-testid="livestream-results-card"], cover link
//   a[data-testid="media-card-thumbnail"][href="/<channel slug>"], category in
//   a[href^="/category/"]. The streamer's display name is the page data's
//   username, else any text/alt/title on the card that equals the slug up to
//   case and punctuation ("RRaenee" for /rraenee), else the slug. Stream
//   titles are matched against every candidate, not one fixed spot: the
//   original title from the page data (src/inject/stream-titles.js; the card
//   itself may only show Kick's translation), headings, the title/text of links
//   to the channel and the cover image's alt. Candidates equal to the streamer
//   name/slug are ignored so a word in a name never hides a stream.
//   Hidden when the streamer is blocked, when its category is blocked (while
//   "Block categories" is on; not on that category's own page), or when its title contains a blocked word (while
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
  // Appended to every × button's hover tooltip; the accessible name stays
  // "Block <name>".
  const TOOLTIP_SUFFIX = " (My'Kick Chrome Extension)";
  const POSITION_ATTR = "data-kt-block-position";
  const REFLOW_ATTR = "data-kt-reflow"; // a grid row whose cells we shift left
  const COL_ATTR = "data-kt-col"; // a cell placed by our --kt-col instead of Kick's column
  // "category-card-next-root" is the redesigned card (Dec 2026): the artwork is
  // no longer a link, the name links from an <h3>, and the viewer badge and a
  // hover-only Follow heart sit directly in the card root.
  const CATEGORY_ROOT = '[data-testid="category-card-root"],[data-testid="category-card-next-root"]';
  const CATEGORY_HEADING = 'h1,h2,h3,h4,h5,h6,[role="heading"]';
  const CATEGORY_NAME = '[data-testid^="category-"]:not([data-testid="category-card-root"],[data-testid="category-card-next-root"])';
  // The category page's own title is data-testid="category-name"; never a card.
  const HOME_CATEGORY_NAME = 'span[data-testid^="category-"]:not([data-testid="category-card-root"],[data-testid="category-card-next-root"],[data-testid="category-name"])';
  const HOME_PATH = /^\/$/;
  const CATEGORIES_PATH = /^\/browse\/categories\/?$/;
  // A category's own page lists only that category's streams.
  const CATEGORY_PAGE = /^\/category\/[^/]+\/?$/;

  let s = null; // settings, null until loaded
  let blockedCategories = new Set();
  let blockedStreamers = new Set();
  let blockedTitleWords = []; // folded with ktFoldTitle
  let followed = null; // Set of normalized slugs/names, null until known
  let followedFrom = null; // the ktFollows list `followed` was built from
  const streamInfo = new Map(); // lowercase channel slug -> { title, name } (MAIN world)
  let scheduled = null;
  const pendingBlocks = { blockedCategories: new Set(), blockedStreamers: new Set() };
  const observedBadges = new Set();
  // Layout reads are the expensive part of an update while Kick is inserting
  // cards (each forces a style recalculation), so they are done once per host /
  // button and repeated only when something can have moved: a badge resized,
  // the window resized or a stylesheet loaded (`remeasure`), or the button's
  // badge is a different element now.
  const checkedHosts = new WeakSet(); // hosts whose CSS position was read
  const placedOn = new WeakMap(); // button -> badge it was sized from (null: no badge)
  let remeasure = false;
  const badgeResizeObserver = typeof ResizeObserver === "function"
    ? new ResizeObserver(() => { remeasure = true; schedule(); })
    : null;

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
    // Browse › Categories: inside the artwork link. Home page cards are buttons
    // without category links; their badge sits in the same kind of panel.
    // Redesigned cards: no artwork link, the badge is a child of the card root.
    const cover = categoryLinks(card).find((a) => a.getAttribute("aria-hidden") !== "true" && a.querySelector("img,picture")) ||
      (card.querySelector(HOME_CATEGORY_NAME) || card.matches(CATEGORY_ROOT) ? card : null);
    if (!cover) return null;
    return cover.querySelector('[data-testid="live-status-dot"]')?.parentElement ||
      [...cover.querySelectorAll("[title]")].find((el) => /^\d[\d,.\s]*$/.test(el.title))?.parentElement ||
      [...cover.querySelectorAll("[data-nosnippet]")].find((el) => /\d/.test(text(el))) || null;
  };

  // Kick's redesigned category card has a Follow heart in the top-right corner
  // (a design-system button that fades in on card hover). The × then copies
  // that button's look and hover behaviour and sits right below it.
  const cornerControl = (badge) => {
    for (const el of badge.parentElement.children) {
      if (el.tagName !== "BUTTON" || el.classList.contains(BUTTON_CLASS) || !el.hasAttribute("data-icon-only")) continue;
      const css = getComputedStyle(el);
      if (css.position !== "absolute" || css.top === "auto" || css.right === "auto") continue;
      if (parseFloat(css.right) > 24 || !(parseFloat(css.height) > 0)) continue;
      return { el, top: parseFloat(css.top), height: parseFloat(css.height) };
    }
    return null;
  };
  const MIRROR_ATTR = "data-kt-mirror";
  const MIRRORED_ATTRS = ["data-scope", "data-part", "data-slot", "data-variant", "data-size", "data-icon-only"];
  const X_ICON = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">' +
    '<path d="M2 2l8 8M10 2l-8 8"/></svg>';
  const MIRROR_ICON = '<span data-scope="button" data-part="adornment" data-slot="button-adornment" aria-hidden="true">' +
    '<svg width="20" height="20" viewBox="0 0 20 20" fill="none" class="inline-block shrink-0">' +
    '<path d="M5.5 5.5l9 9M14.5 5.5l-9 9" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/></svg></span>';
  // Copy the heart's classes and data attributes (same size, glass background,
  // hover fade-in) and put the × one gap below it.
  const mirrorControl = (btn, control) => {
    const cls = `${control.el.className} ${BUTTON_CLASS}`;
    if (btn.className !== cls) btn.className = cls;
    for (const name of MIRRORED_ATTRS) {
      const v = control.el.getAttribute(name);
      if (v === null) btn.removeAttribute(name);
      else if (btn.getAttribute(name) !== v) btn.setAttribute(name, v);
    }
    if (!btn.hasAttribute(MIRROR_ATTR)) {
      btn.setAttribute(MIRROR_ATTR, "");
      btn.innerHTML = MIRROR_ICON;
    }
    btn.style.removeProperty("right");
    btn.style.removeProperty("width");
    btn.style.removeProperty("height");
    btn.style.top = `${control.top + control.height + 4}px`;
  };
  const unmirror = (btn) => {
    if (!btn.hasAttribute(MIRROR_ATTR)) return;
    btn.removeAttribute(MIRROR_ATTR);
    for (const name of MIRRORED_ATTRS) btn.removeAttribute(name);
    btn.className = BUTTON_CLASS;
    btn.innerHTML = X_ICON;
  };

  // The element to hide for a card. On the home page Kick wraps each card in
  // its own grid/scroller cell; hiding only the card would leave that cell as
  // an empty slot, so the outermost wrapper that holds nothing else is used.
  // Where cards sit directly in the grid (Browse) this is the card itself.
  const cellOf = (el) => {
    let cell = el;
    while (cell.parentElement && cell.parentElement.childElementCount === 1 &&
        !cell.parentElement.matches("section,main,body,[data-testid]")) {
      cell = cell.parentElement;
    }
    return cell;
  };

  // Home page "Categories For You": a <button> card (no category link) with the
  // name in span[data-testid="category-<name>"], in its own grid cell.
  const homeCategoryCards = (cards) => {
    for (const name of document.querySelectorAll(HOME_CATEGORY_NAME)) {
      const button = name.closest("button,a");
      if (!button || !button.querySelector("img") || button.closest(CATEGORY_ROOT)) continue;
      cards.add(cellOf(button));
    }
  };

  const findCategoryCards = () => {
    const cards = new Set(document.querySelectorAll(CATEGORY_ROOT));
    if (HOME_PATH.test(location.pathname)) homeCategoryCards(cards);
    if (!CATEGORIES_PATH.test(location.pathname)) return cards;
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

  // Card names are read several times per update (keys, titles, button label);
  // within one update() pass each card's name is computed once.
  let nameMemo = null; // Map(card -> Map(kind -> name)) during update(), else null
  const memoName = (read) =>
    function (card) {
      if (!nameMemo) return read.call(this, card);
      let byKind = nameMemo.get(card);
      if (!byKind) nameMemo.set(card, (byKind = new Map()));
      if (!byKind.has(this)) byKind.set(this, read.call(this, card));
      return byKind.get(this);
    };

  const categoryCard = {
    path: /^\/(?:browse\/categories\/?)?$/, // Browse › Categories and the home page
    cards: findCategoryCards,
    // Share the viewer badge's transformed panel so both controls stay aligned
    // through Kick's hover tilt. Never use the aria-hidden background link.
    buttonHost: (card) => categoryViewerBadge(card)?.parentElement || card,
    // Only reads layout (update() applies the result after all reads, so a
    // pass forces one style recalculation instead of one per card). Returns
    // false while the badge isn't laid out yet.
    measureButton(card) {
      const badge = categoryViewerBadge(card);
      if (badge && !observedBadges.has(badge)) {
        observedBadges.add(badge);
        badgeResizeObserver?.observe(badge);
      }
      if (!badge) return { top: "6px", right: "6px", size: "20px", badge: null };
      const css = getComputedStyle(badge);
      // SSR/hydration can insert the badge before Kick's stylesheet arrives.
      // Keep a new button detached until the real badge layout is available.
      // CSS insets stay correct even while a hidden card has zero offsets.
      if (css.position !== "absolute" || css.top === "auto" ||
          css.left === "auto" || !(parseFloat(css.height) > 0)) return false;
      const control = cornerControl(badge);
      if (control) return { mirror: control, badge };
      return { top: css.top, right: css.left, size: css.height, badge };
    },
    name: memoName(function (card) {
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
    }),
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
    path: /^\/(?:browse\/?|category\/[^/]+\/?)?$/, // Browse › Livestreams, category pages, home page
    cards: () => document.querySelectorAll('div[data-testid="livestream-results-card"]'),
    cover: 'a[data-testid="media-card-thumbnail"]',
    buttonHost(card) { return card.querySelector(this.cover); },
    // Kick usernames and channel slugs differ only in case and punctuation, so
    // the display name is whatever on the card normalizes to the slug. No
    // fixed spot: it has been an avatar alt, a link title and a plain span.
    name: memoName(function (card) {
      const slug = channelSlug(card.querySelector(this.cover));
      const key = ktNormalize(slug);
      if (!key) return slug;
      const same = (v) => (v = v?.trim()) && ktNormalize(v) === key ? v : "";
      const fromData = same(streamInfo.get(slug.toLowerCase())?.name);
      if (fromData) return fromData;
      const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode());) {
        const v = same(node.data);
        if (v && !node.parentElement?.closest(`.${BUTTON_CLASS}`)) return v;
      }
      for (const el of card.querySelectorAll("img[alt],[title],[aria-label]")) {
        if (el.closest(`.${BUTTON_CLASS}`)) continue;
        const v = same(el.getAttribute("alt")) || same(el.getAttribute("title")) || same(el.getAttribute("aria-label"));
        if (v) return v;
      }
      return slug;
    }),
    keys(card) {
      return keysOf(this.name(card), channelSlug(card.querySelector(this.cover)));
    },
    categoryKeys(card) {
      const link = card.querySelector('a[href^="/category/"]');
      return keysOf(text(link), categorySlug(link));
    },
    // Every text on the card that may be the stream title. Kick has moved the
    // title between a[title], image alts and plain headings, and may show only
    // a translation, so no single selector is trusted.
    titles(card) {
      const cover = card.querySelector(this.cover);
      const slug = channelSlug(cover).toLowerCase();
      const own = new Set([...this.keys(card), ...this.categoryKeys(card)]);
      const out = new Set();
      const add = (value) => {
        const v = value?.trim();
        if (v && !own.has(ktNormalize(v))) out.add(v);
      };
      add(streamInfo.get(slug)?.title);
      for (const el of card.querySelectorAll(CATEGORY_HEADING)) add(text(el));
      for (const a of card.querySelectorAll("a[href]")) {
        if (a === cover || a.getAttribute("aria-hidden") === "true" || channelSlug(a).toLowerCase() !== slug) continue;
        add(a.getAttribute("title"));
        // A link that wraps the whole info block (avatar, name, title) would
        // mix the name into the text; its heading is collected above anyway.
        if (!a.querySelector("img,picture")) add(text(a));
      }
      for (const img of cover?.querySelectorAll("img[alt]") || []) add(img.alt);
      return [...out];
    },
    hasBlockedTitle(card) {
      if (!s.blockTitles || !blockedTitleWords.length) return false;
      return this.titles(card).some((t) => {
        const title = ktFoldTitle(t);
        return blockedTitleWords.some((w) => title.includes(w));
      });
    },
    isBlocked(card) {
      const keys = this.keys(card);
      if (s.blockStreamers && keys.some((k) => blockedStreamers.has(k))) return true;
      // On a category's own page every card has that category; opening it is a
      // deliberate choice, so a blocked category does not empty the page.
      const byCategory = s.blockCategories && !CATEGORY_PAGE.test(location.pathname) &&
        this.categoryKeys(card).some((k) => blockedCategories.has(k));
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
    [${REFLOW_ATTR}] > [${COL_ATTR}] { grid-column: var(--kt-col) !important; }
    .${BUTTON_CLASS}:not([${MIRROR_ATTR}]) {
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
    .${BUTTON_CLASS}:not([${MIRROR_ATTR}]):hover { opacity: 1; background: #e5484d; }
    .${BUTTON_CLASS}:not([${MIRROR_ATTR}]):focus-visible { opacity: 1; outline: 2px solid #53fc18; outline-offset: 2px; }
    .${BUTTON_CLASS}:not([${MIRROR_ATTR}]):active { transform: scale(0.92); }
    .${BUTTON_CLASS}:not([${MIRROR_ATTR}]) svg { width: 12px; height: 12px; pointer-events: none; }
    /* Mirrored × (looks like Kick's Follow heart): keep our own hover/press feedback. */
    .${BUTTON_CLASS}[${MIRROR_ATTR}] {
      transition: opacity .2s cubic-bezier(.22,1,.36,1), translate .25s var(--ease-header-hover), scale .25s var(--ease-header-hover),
        color .15s, background-color .15s, transform .1s;
    }
    .${BUTTON_CLASS}[${MIRROR_ATTR}]:hover { background-color: #e5484d; color: #fff; }
    .${BUTTON_CLASS}[${MIRROR_ATTR}]:active { transform: scale(0.92); }
    .${BUTTON_CLASS}[${MIRROR_ATTR}] svg { pointer-events: none; }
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
    btn.setAttribute("aria-label", `Block ${name}`);
    btn.title = `Block ${name}${TOOLTIP_SUFFIX}`;
    btn.innerHTML = X_ICON;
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
      cellOf(card).toggleAttribute(BLOCKED_ATTR, true); // hide right away, including during pending writes
    });
    return btn;
  };

  // Home page carousels put every cell at an explicit inline `grid-column: N`
  // (plus an invisible spacer in column 1), so a hidden cell would leave its
  // column empty. While a row has hidden cells, each cell gets --kt-col = its
  // column minus the hidden columns before it, applied by our !important rule;
  // Kick's own inline value is never touched, so React stays in charge of it.
  // Rows whose children don't all have a numeric column are left alone.
  const inlineColumn = (el) => {
    const m = (el.getAttribute("style") || "").match(/(?:^|;)\s*grid-column(?:-start)?\s*:\s*(\d+)/);
    return m ? Number(m[1]) : 0;
  };
  const clearRow = (row) => {
    row.removeAttribute(REFLOW_ATTR);
    for (const el of row.querySelectorAll(`:scope > [${COL_ATTR}]`)) {
      el.removeAttribute(COL_ATTR);
      el.style.removeProperty("--kt-col");
    }
  };
  const reflowRow = (row) => {
    if (!row?.isConnected) return;
    const cells = [...row.children].map((el) => ({ el, col: inlineColumn(el) }));
    const hidden = cells.filter((c) => c.col && c.el.hasAttribute(BLOCKED_ATTR)).map((c) => c.col);
    if (!hidden.length || cells.some((c) => !c.col)) return clearRow(row);
    row.setAttribute(REFLOW_ATTR, "");
    for (const { el, col } of cells) {
      const next = String(col - hidden.filter((h) => h < col).length);
      if (el.style.getPropertyValue("--kt-col") !== next) el.style.setProperty("--kt-col", next);
      el.setAttribute(COL_ATTR, "");
    }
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
    // Three phases so layout is not thrashed: (1) DOM-only reads, then the
    // hide/show writes; (2) computed-style reads for every card, after those
    // writes (same values the old per-card order saw); (3) button writes.
    nameMemo = new Map();
    try {
      const items = [];
      for (const kind of KINDS) {
        const onPage = kind.path.test(location.pathname);
        const buttons = onPage && kind.showButton();
        for (const card of kind.cards()) {
          const blocked = onPage && kind.isBlocked(card);
          const host = kind.buttonHost(card);
          const name = kind.name(card);
          items.push({
            kind,
            card,
            blocked,
            name,
            host: buttons && host && name ? host : null,
            existing: [...card.querySelectorAll(`.${BUTTON_CLASS}`)],
          });
        }
      }
      // Anything hidden earlier that is no longer a blocked card's cell (e.g. a
      // wrapper that held one card and has since received more) is shown again.
      const stale = new Set(document.querySelectorAll(`[${BLOCKED_ATTR}]`));
      for (const it of items) {
        if (!it.blocked) continue;
        const cell = cellOf(it.card);
        stale.delete(cell);
        cell.setAttribute(BLOCKED_ATTR, "");
      }
      for (const el of stale) el.removeAttribute(BLOCKED_ATTR);
      const rows = new Set(document.querySelectorAll(`[${REFLOW_ATTR}]`));
      for (const it of items) if (it.blocked) rows.add(cellOf(it.card).parentElement);
      for (const row of rows) reflowRow(row);
      for (const it of items) {
        if (!it.host) continue;
        it.btn = it.existing.shift() || makeButton(it.kind, it.card);
        if (!checkedHosts.has(it.host)) {
          checkedHosts.add(it.host);
          it.staticHost = getComputedStyle(it.host).position === "static";
        }
        // A button already placed from the same badge keeps its size/inset.
        const placed = it.kind.measureButton && !remeasure && it.btn.parentElement === it.host &&
          placedOn.has(it.btn) && placedOn.get(it.btn) === categoryViewerBadge(it.card);
        it.place = it.kind.measureButton && !placed ? it.kind.measureButton(it.card) : null;
      }
      for (const it of items) {
        const { host, btn, place } = it;
        if (host) {
          if (it.staticHost) host.setAttribute(POSITION_ATTR, "");
          // Size/position a new button before inserting it: its first painted
          // frame must already match the viewer badge, not the generic 24px CSS.
          if (place === false) {
            btn.remove();
            placedOn.delete(btn);
          } else {
            if (place?.mirror) {
              mirrorControl(btn, place.mirror);
              placedOn.set(btn, place.badge);
            } else if (place) {
              unmirror(btn);
              btn.style.top = place.top;
              btn.style.right = place.right;
              btn.style.width = btn.style.height = place.size;
              placedOn.set(btn, place.badge);
            }
            if (btn.parentElement !== host) host.appendChild(btn);
          }
          const label = `Block ${it.name}`;
          const tooltip = label + TOOLTIP_SUFFIX;
          if (btn.title !== tooltip) btn.title = tooltip;
          if (btn.getAttribute("aria-label") !== label) btn.setAttribute("aria-label", label);
        }
        for (const old of it.existing) old.remove();
      }
      remeasure = false;
    } finally {
      nameMemo = null;
    }
  };

  const schedule = () => {
    if (!scheduled) scheduled = setTimeout(update, 50);
  };

  // More cards load while scrolling, and Kick navigates without page loads.
  // Elsewhere (channel pages with a busy chat) there is nothing to do; the
  // cards and our buttons unmount with the Browse page itself. So the page is
  // only observed while a Browse page is open: on a channel page the chat
  // would otherwise make the browser queue a record for every new message.
  const onBrowsePage = () => KINDS.some((kind) => kind.path.test(location.pathname));
  // The home page's featured carousel has a live chat: its mutations never
  // concern cards, so they don't trigger an update.
  const IGNORED_AREAS = '[data-testid="carousel"],#chatroom-messages';
  const relevant = (rec) => {
    const el = rec.target.nodeType === Node.ELEMENT_NODE ? rec.target : rec.target.parentElement;
    return !el?.closest(IGNORED_AREAS);
  };
  const pageObserver = new MutationObserver((records) => {
    if (!scheduled && onBrowsePage() && records.some(relevant)) schedule();
  });
  let observing = false;
  const observePage = (on) => {
    if (on === observing) return;
    observing = on;
    if (!on) return pageObserver.disconnect();
    pageObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["href", "alt", "title", "aria-label", "data-testid"],
    });
  };
  const routeAware = ktOnRouteChange(() => {
    observePage(onBrowsePage());
    schedule();
  });
  // Without route events, keep observing everywhere as before.
  observePage(routeAware ? onBrowsePage() : true);
  document.addEventListener("load", (e) => {
    if (onBrowsePage() && e.target instanceof HTMLLinkElement && e.target.relList.contains("stylesheet")) {
      remeasure = true;
      schedule();
    }
  }, true);
  window.addEventListener("resize", () => {
    if (!onBrowsePage()) return;
    remeasure = true;
    schedule();
  }, { passive: true });

  const applySettings = (next) => {
    s = next;
    blockedCategories = new Set([...keysOf(...(s.blockedCategories || [])), ...pendingBlocks.blockedCategories]);
    blockedStreamers = new Set([...keysOf(...(s.blockedStreamers || [])), ...pendingBlocks.blockedStreamers]);
    blockedTitleWords = (s.blockedTitleWords || []).map(ktFoldTitle).filter(Boolean);
    schedule();
  };

  // Original stream titles and display names from the MAIN world (stream-titles.js).
  window.addEventListener("message", (e) => {
    const d = e.data;
    if (e.source !== window || !d || d.source !== "kick-tools" || d.dir !== "to-bridge" || d.type !== "stream-titles") return;
    if (!Array.isArray(d.titles)) return;
    let changed = false;
    for (const entry of d.titles) {
      const [slug, value] = Array.isArray(entry) ? entry : [];
      const [title, name] = Array.isArray(value) ? value : [value];
      if (typeof slug !== "string" || typeof title !== "string") continue;
      const key = slug.toLowerCase();
      const info = { title, name: typeof name === "string" ? name : "" };
      const prev = streamInfo.get(key);
      if (prev && prev.title === info.title && prev.name === info.name) continue;
      streamInfo.delete(key);
      streamInfo.set(key, info);
      changed = true;
    }
    while (streamInfo.size > 3000) streamInfo.delete(streamInfo.keys().next().value);
    if (changed && streamCard.path.test(location.pathname)) schedule();
  });
  window.postMessage({ source: "kick-tools", dir: "to-page", type: "stream-titles-request" }, "*");

  // Don't decide anything before the stored follow list has been read.
  ktFollows.ready.then(() => ktOnSettings(applySettings));
})();
