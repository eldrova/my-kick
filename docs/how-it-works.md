# How it works

Technical notes on My'Kick.

## Lock stream quality
Kick uses the Amazon IVS player:
- On player `READY` it reads `sessionStorage.stream_quality` (a height). If a rendition with that height exists it calls `setQuality()`, otherwise `setAutoQualityMode(true)`.
- On every new stream it clears that value if it is 1080 or higher, so a 1080p choice is never remembered.
- In Auto mode the ceiling on desktop is **720p** (1080p only in TV mode).

`src/inject/quality-lock.js` runs in the page's MAIN world at `document_start` and catches the player's `setAutoQualityMode`. While the lock is on, "switch to Auto" becomes "select the highest rendition".

## Turbo switching (`fastStreamSwitch`)
Before calling `player.load()` for a new stream, Kick waits for its ad SDK checks to settle. Kick's player loads four ad SDKs, and every loader looks for an existing `<script src="...">` first and waits for its `load`/`error` event; only when there is none does it add a tag:

| SDK | Script | Timeout | Runs |
|---|---|---|---|
| Open Measurement | `/om/omweb-v1.js` | 4 s | once per page (React Query `["datazoom","preflight"]`, loaded before Datazoom) |
| Datazoom | `/datazoom/2.33.0/datazoom.js` | 4 s | once per page (same query) |
| Google IMA | `imasdk.googleapis.com/js/sdkloader/ima3.js` | 5–6 s | once per page (`["ima","preflight"]`) |
| Google PAL | `imasdk.googleapis.com/pal/sdkloader/pal.js` | 2 s | **every stream** (`["pal","nonce",<videoId>]`) |

The once-per-page queries use `staleTime: Infinity, retry: false`, so a failure is cached too. When an ad blocker blocks an SDK, the failed tag stays in the page, so a later attempt finds that dead tag, waits for an event that never fires and hits the timeout. With Kick's current player that is the PAL nonce on every channel switch (earlier versions also re-ran the Datazoom check, ~6 s per switch).

`src/content/fast-switch.js` listens for script `error` events (capture phase on `window`) and removes failed tags of all four SDKs (`imasdk.googleapis.com`, `kick.com/datazoom/`, `kick.com/om/`). The next attempt creates a fresh tag, which fails immediately, and playback starts without waiting. Without an ad blocker the scripts load normally and nothing is removed. Turbo switching only removes this wait; it does not block any ad (see Ad blocker).

As of December 2026 Kick's own loader (shared by all four SDKs) removes its tag on `error` and on timeout, so a later attempt already creates a fresh tag. Turbo switching is then redundant but harmless; it still covers older bundles.

## Ad blocker (`blockAds`)
Kick's live ads are not requested by the page. Amazon IVS inserts them into the stream server-side: the recording of a live stream shows them as SCTE-35 date ranges (`IVS1:midroll`, 30 s, every 30 minutes from 15 minutes after the stream starts), and during a break the normal player simply plays the ad segments. There is no ad request to block, so the ads have to be avoided before the stream is loaded.

Whether a viewer gets them is decided by the playback token. The player gets its stream URLs from `POST web.kick.com/api/v1/stream/<id>/playback` (live and new VODs), whose JSON body names the player in `video_player.player.player_name`. The `token` of the returned IVS `playback_url.live` is a JWT, and its claims depend on that name:
- `"web"` (kick.com): `aws:ads-player-params` (channel, viewer tier, consent, PAL nonce, …), plus `aws:ads-playback-config-name` and `aws:ads-reporting-mode` when the ad SDKs loaded. IVS inserts the ad breaks for this token.
- `"embedded_player"` (player.kick.com embeds): `aws:ads-opt-out`. Same channel, renditions, DVR and VOD URLs, no ad breaks. The VOD response also leaves out `vod_session` (the ad tracking session).

With an ad token, a filled break shows up in the live media playlist as `#EXT-X-DATERANGE` entries of class `live-video-net-stitched-ad-break-start` (`AD-ROLL-TYPE="midroll"`, `DURATION=30.000`), `live-video-net-stitched-ad-creative-start` (`X-AD-SYSTEM="GDFP"`, VAST ad/creative ids), an `#EXT-X-DISCONTINUITY`, segments titled with the ad's asset id instead of `live`, and `live-video-net-stitched-ad-break-end`. Polled side by side during the same break, the `embedded_player` playlist had none of these and kept its `live` segments. Not every break is filled: on some channels the recording had a break while no viewer token got an ad.

Not every session uses this request. When the player's `playbackApi` is not enabled for a session, it takes `playback_url` from `GET kick.com/api/v2/channels/<slug>/info` instead; in December 2026 that token carried `aws:ads-opt-out` for guests and signed-in viewers alike. Both paths were seen on the same day, for different sessions.

Nothing else decides it: a body that only differs in `player_name` (same SDK flags, PAL nonce, `player_version`, `Authorization` header) gets the opt-out token. The name is case-sensitive.

`src/inject/ad-block.js` (MAIN world, all frames) adds a fetch hook (`common.js`) for that request and, while the setting is on, sends `player_name: "embedded_player"`. The response is passed to Kick untouched. The hook waits for the settings, so the first request after a page load is covered too.

Kick also has a client-side Google IMA player (`ima3.js`, VAST from `pubads.g.doubleclick.net/gampad/ads`, iu `/23343229796/Kick_Video/live/ima_player`) for pre- and post-rolls. The page asks it for an ad with `document` events `app:trigger-preroll` / `app:trigger-postroll` (currently only the post-roll is used, when a live stream ends). `ad-block.js` listens for both in the capture phase on `document` and calls `stopImmediatePropagation()` while the setting is on, so the IMA component never starts. A swallowed pre-roll is answered with `ima:preroll-resolved`, the event the IMA component sends when content may start.

The token is fetched when a stream loads, so turning the setting on reloads the Kick tab (`data-reload-on-enable`). Turning it off applies from the next stream load.

## Copy link for VLC
`src/content/vlc-link.js` (top frame only) answers the popup's `get-vlc-link` message. It runs in the page's origin, so Kick's API calls carry the site's own cookies and pass Cloudflare like the site does.

- **Live** (`/<slug>`): `GET /api/v2/channels/<slug>` → `playback_url`, an IVS master playlist with a `?token=` that expires ~10 minutes after it is issued. Public channels play without the token, so the bare URL is checked and copied when it works; that link keeps working for as long as the channel is live. Offline → `livestream` is null.
- **VOD** (`/<slug>/videos/<id>`, `/video/<id>`): older VODs (UUID ids) have a permanent `source` on `GET /api/v1/video/<id>`. Newer VODs return 404 there and only come from `POST web.kick.com/api/v1/stream/<id>/playback` (the body is the player/session info the site sends). Its `playback_url.vod` is a proxy that expires after an hour, but `playback_url.thumbnail` points into the same IVS recording folder: `.../media/thumbnails/thumbnail-sheet-{index}.webp` → `.../media/hls/master.m3u8` is the plain, permanent master playlist. The `vod` URL is only used when that doesn't load.
- **Clip** (`/<slug>/clips/<clip_id>`, `?clip=<clip_id>`): `GET /api/v2/clips/<clip_id>` → `clip.video_url`.

Links that still carry a token are flagged `temporary`, and the popup says to open them soon. The popup also shows the link in a read-only field in case the clipboard write fails.

## Following sidebar
`/api/v2/channels/followed` returns 5 channels per page, live channels first (by viewers), then offline. The sidebar shows 5 rows and each "Show More" click adds 5 (fetching the next page when needed).

The server always returns 5 per page, but the cursor is a plain offset, so pages can be fetched in parallel.

`src/inject/following-expand.js` (MAIN world) expands the list without clicks:
1. It wraps `fetch`. When Kick requests the first page, it fetches all pages in parallel batches and returns them as a single page with `nextCursor: null`. Kick's own 5-minute refetch goes through the same path, so newly live channels show up and the list stays complete. With "Hide offline channels" on it stops after the first batch that contains an offline channel.
2. Through React's fiber it sets the list's row counter (a `useState(5)`) to a large number, so every row renders at once.

When a toggle changes, it calls the list query's `refetch()` so the change applies right away.

`src/content/following.js` hides the Show More / Show Less bar and marks offline rows (no category line, no green live dot) so CSS can hide them.

## Auto-accept chat rules
Accepting chat rules is purely client-side, there is no API call:
- The rules come from `GET web.kick.com/api/v1/channels/{id}/chat/settings` (`data.rules`).
- "I agree" stores `{ chatroomId: id, hash: hash(rules) }` in `localStorage.accepted_chat_rules` (Java-style string hash). The box is skipped when the channel has an entry with a matching hash, so it comes back if the rules change.

`src/inject/chat-rules.js` (MAIN world) catches the settings response and writes that entry before Kick reads it, so the box never opens. It also fires Mantine's `mantine-local-storage` event, which updates an already mounted chat, so turning the toggle on closes a box that is already open.

## Keep deleted messages
Chat events come over the Centrifugo WebSocket (`wss://realtime.<region>.platform.kick.com/connection/websocket`, channel `chatrooms.<id>.v2`). A deletion is `App\Events\MessageDeletedEvent` with `{ id, message: { id }, aiModerated, violatedRules }`.

Kick never really removes the message: `handleDeleteChatMessageEvent` in the chat store sets `ui_metadata.deleted` to `"mod_deleted"` when `userCanModerate` is true, otherwise `"user_deleted"`. The message row renders `mod_deleted` as the original text struck through + "(Deleted)" (+ "AI Mod" badge and rule), and `user_deleted` as "Deleted by a moderator". `handleBanUserEvent` likewise marks a banned user's messages "(Banned)" / "(Timed out)" for moderators but removes them for everyone else.

`src/inject/chat-deleted.js` (MAIN world) makes `userCanModerate` read true only while one of those two handlers runs, so Kick picks its moderator display. The store copies its state with `Object.assign` on every update, so setters on `Object.prototype` for `userCanModerate`, `handleDeleteChatMessageEvent` and `handleBanUserEvent` install the wrapped versions on each copy. The real `userCanModerate` value is never changed. Messages deleted before you opened the chat come from the server with their text already replaced ("Deleted by a moderator"), so the original can't be shown.

In moderator mode `handleBanUserEvent` also calls `addEntry()` with a `MOD_ACTION` entry (`<mod> timed out <user> for 30 minutes`). Viewers never got that line, so the wrapped `addEntry` drops it while the ban handler runs in forced moderator mode, unless "Show ban notices" is on. Real moderators still get it.

`src/content/chat-deleted-style.js` restyles that moderator look: no strikethrough, badges/username/message at 45% opacity, a faint red row background, and the " (Deleted)" text hidden while the "AI Mod" / rule badges inside the same span stay visible. It's plain CSS with `:has()` (works with the virtualized chat that recycles rows); only the "(Deleted)" label is found by a script, since CSS can't tell it apart from "(Banned)" by text.

## Block categories and streamers
`src/content/blocking.js` handles both Browse pages, category pages (`/category/<slug>`, same stream cards as Browse › Livestreams) and the home page (`/`: the same stream cards plus "Categories For You" cards, which are `<button>`s named by `span[data-testid="category-<name>"]`; a blocked one hides its whole grid cell). On a category's own page a blocked category does not hide its streams, so the page never ends up empty; streamer and title blocks still apply there. Mutations inside the home page's featured carousel (it has a live chat) are ignored. A blocked card hides its whole wrapper cell when Kick wraps each card in one (home page rows), and in home page carousels, where Kick pins every cell to an inline `grid-column: N`, the following cells get a `--kt-col` shifted left by the hidden columns (applied by an `!important` rule, Kick's inline value untouched), so no empty slot is left. Names, slugs and every blocked entry are normalized the same way (lowercase, only letters and digits) before comparing. Cards loaded while scrolling are handled by a MutationObserver, which is connected only while a Browse page is open (route changes come from the Navigation API's `currententrychange`), so a busy chat on a channel page is never observed. Each update first reads the DOM and computed styles for all cards and then writes, so a pass forces one style recalculation instead of one per card.

- **Browse › Categories** (`/browse/categories`): cards are found by `[data-testid="category-card-root"]` or the redesigned `[data-testid="category-card-next-root"]` (December 2026), regardless of tag. In the redesigned card the artwork is not a link, the name links from an `<h3>`, and the viewer badge sits directly in the card root next to a hover-only Follow heart in the top-right corner; the × then moves left of that heart (heart inset + width + 4 px) instead of covering it. If that marker changes, artwork links to the same-origin `/category/<slug>` route are grouped with their nearest heading/card container, stopping before a container contains different categories. Names come from headings, category testids, image alt text or link labels, with the URL slug as a final fallback. No Kick layout classes are used. Tag chips (`/browse?tags=...`) are ignored. The × button shares the viewer-count badge's transformed artwork panel and copies its CSS top inset, height and edge spacing before insertion, so its first visible frame is already aligned and it stays aligned during the hover tilt. Buttons wait for the badge stylesheet; badge resize and stylesheet-load events refresh their placement. It stays visible while category block buttons are enabled; no hover visibility or animation-delay logic is used. If the badge cannot be found, the card itself is the fallback host. Kick's `aria-hidden` background category link is never used. Added/recycled cards and changes to links or names are observed.
- **Browse › Livestreams** (`/browse`): each card is `div[data-testid="livestream-results-card"]`. The channel slug comes from the cover link `a[data-testid="media-card-thumbnail"]` (`/<slug>`), the display name (used for the × button's label and saved entry) from the page data's `channel.username`, else from any text, `alt`, `title` or `aria-label` on the card that equals the slug up to case and punctuation (`RRaenee` for `/rraenee`; it has moved from the avatar `alt` to a plain `span`), else the slug itself, and the category from `a[href^="/category/"]` (its text, since slugs can be odd like `rv-there-yet--1`). Stream titles are not read from one fixed spot, because Kick keeps moving them (two `a[title]` links, then image `alt`s, now a single `a[title]` with an `h3`, and image `alt`s are empty) and may show only a machine translation with a "See original" button. Every candidate on the card is checked: the original title from the page data (see below), all headings, the `title` and text of links to `/<slug>` (except the cover and `aria-hidden` links) and the cover image `alt`s. Candidates equal to the streamer name/slug or the category are dropped, so a blocked word that only appears in a name or category never hides a stream. The original title is not in the DOM for translated cards. `src/inject/stream-titles.js` (MAIN world) builds a channel slug → original title map from two sources, matched by data shape (any object with a string `title` and a `channel.slug` / `channel_slug` / `slug`): JSON responses of Kick's livestream APIs (`web.kick.com/api/v1/livestreams` for later pages) and the React props above rendered links to `/<slug>` (the server-rendered first page; fiber and alternate are both checked). It posts new entries as `[slug, [title, username]]` in `{ source: "kick-tools", dir: "to-bridge", type: "stream-titles" }`; `blocking.js` asks for the full map on start (`stream-titles-request`) and looks titles up by the card's own cover slug, so recycled card nodes can't get a stale title. A card is hidden if its streamer is blocked, or its category is blocked while "Block categories" is on, or its title contains a blocked word while "Hide by title" is on, unless (for category and title) "Keep followed streamers" is on and the user follows that channel.

Streamer and category names are compared with `ktNormalize` (lowercase, accents removed, `ı` → `i`, only `a-z0-9` kept), so `kendine muzisyen`, `KendineMuzisyen` and the slug `kendinemuzisyen` are the same entry. Title words are compared with `ktFoldTitle` (`src/shared/settings.js`): lowercase, accents removed (NFKD), `ı` → `i`, whitespace collapsed. Unlike `ktNormalize` it keeps spaces, punctuation and non-Latin letters, so phrases and Turkish words work, and the check is a plain substring match.

## Follow list
`src/content/follows.js` loads the user's full follow list from `GET /api/v2/channels/followed-page?cursor=N` (20 channels per page, live first, `nextCursor` until the end; fields: `channel_slug`, `user_username`, `is_live`, `category_name`, `viewer_count`, `profile_picture`, `banner_picture`). The endpoint needs the `session_token` cookie sent as `Authorization: Bearer ...`; cookies alone return 401. The list (slugs and names only) is also stored in `chrome.storage.local`. On page load `blocking.js` waits for that stored copy before making any decision, so followed channels are never hidden first and shown again later; the fresh list is fetched in the background when the stored one is older than 10 minutes (it only holds slugs and names, which change only on follow/unfollow). Only the very first load, with nothing stored yet, has to wait for the network.

Other follow-related endpoints: `/api/v2/channels/followed` (same list, 5 per page, used by the sidebar), `/api/v1/user/livestreams` (only live followed channels, with title, categories, tags, thumbnail), `/api/v1/user/categories/top` (followed categories). `/api/v1/channels/followed` is not a follow list: it resolves "followed" as a channel slug.

Category block buttons are added next to the viewer badge (or to the card if no badge is found); streamer buttons remain inside the cover link. Their click handlers call `preventDefault()` and `stopPropagation()` so the click neither follows a link nor reaches Kick's React handlers, then add the card's current category or streamer name to `blockedCategories` / `blockedStreamers`. Pending block keys remain active during asynchronous storage writes and settings refreshes, so a hidden card cannot briefly reappear and shift the catalog twice. Failed writes refresh the saved state.

## Keep quality in background (`keepQualityInBackground`)
Kick creates its Amazon IVS player with `optimizeBackgroundPlayback: { enabled: true, switchDelayMs: 60000 }` (the SDK default is `enabled: false`). When the tab is hidden the player posts `{ funcName: "setVisible", args: [false] }` to its video worker, and the worker drops to a low rendition 60 s later, until the tab is visible again (`setVisible(true)`).

`src/inject/background-quality.js` (MAIN world) wraps `Worker.prototype.postMessage`. While the setting is on it rewrites `setVisible(false)` to `setVisible(true)`, so the worker never learns the tab went to the background and keeps the quality. Toggling the setting re-sends the correct state to every player worker, so it works without a reload. No other message is touched.

## Performance notes
- Content scripts are split by frame: player-related scripts (`common.js`, ad blocker, quality lock, background quality, chat rules, deleted messages, `settings.js`, `bridge.js`, Turbo switching) run in all frames, so they also work in embedded players and chats; everything else runs only in the top frame.
- `src/inject/common.js` installs a single `window.fetch` wrapper. Requests no hook matches get the original fetch promise untouched. Hooks: ad blocker (playback request), chat rules, Following merge, stream titles. A hook can pass changed arguments on with `next(input, init)`.
- Each content script gets settings through `ktOnSettings` (one storage read and one `storage.onChanged` listener per frame); MAIN-world scripts through `window.__kickTools.onSettings`.
- The deleted-message styler watches the page but only schedules work for mutations that can add or change a "(Deleted)" label or a marked row. It marks the element holding badges/username/message with a class instead of using `:has(> … > .line-through) > :not(…)`: a `:has()` whose subject is any element made Chrome evaluate it for nearly every element on every style recalculation, on every page (measured on a category page loading ~100 cards: ~1.35 s of long frames vs ~0.5 s without the extension; ~0.7 s after the change). Avoid `:has()` rules whose rightmost compound is unconstrained.
- `blocking.js` reads layout (host `position`, badge insets) once per host/button; it re-measures only after a badge resize, a window resize, a stylesheet load, or when a button's badge element changed.
- The Following sidebar watchers (observer + re-attach poll) run only while "Expand Following" is on.
- `stream-titles.js` only observes on `/browse` while "Hide by title" or streamer blocking is on, and does not re-walk React fibers of links it already processed.

## Project layout

```
manifest.json
src/inject/common.js         MAIN world, shared: one fetch wrapper with hooks, settings from the bridge, route changes
src/inject/ad-block.js       MAIN world, ad-free playback token, blocks IMA pre/post-roll triggers
src/inject/quality-lock.js   MAIN world, IVS player hook
src/inject/background-quality.js  MAIN world, keeps stream quality in background tabs
src/inject/following-expand.js  MAIN world, loads the whole Following list at once
src/inject/chat-rules.js     MAIN world, auto-accepts chat rules
src/inject/chat-deleted.js   MAIN world, keeps deleted chat messages visible
src/inject/stream-titles.js  MAIN world, original (untranslated) stream titles and streamer names on Browse
src/content/bridge.js        passes settings to the page, reports player status to the popup
src/content/fast-switch.js   removes failed ad SDK scripts so stream switches don't wait
src/content/chat-deleted-style.js  look of kept deleted messages (dimmed, red tint)
src/content/following.js     hides the Show More/Less bar and offline rows
src/content/follows.js       loads and caches the user's full follow list
src/content/blocking.js      category / streamer block lists on the Browse pages
src/content/vlc-link.js      resolves the tab's stream / VOD / clip to an .m3u8 link for VLC
src/shared/settings.js       default settings (add new feature flags here), name/title matching, shared settings listener (ktOnSettings), route changes
src/shared/backup.js         export / import helpers (popup and options page only)
src/popup/                   popup UI
src/options/                 options page: backup & restore
```

To add a feature: add a key to `KT_DEFAULT_SETTINGS`, add a `.feature` row with `data-setting="<key>"` to `popup.html` (use `data-requires="<parent key>"` for a sub-option), and read the setting in a content script. Several rows can share one `data-setting` (each needs its own `id`); the popup keeps them in step.

Every feature applies live when switched on, except ones that can only work from page load. Mark those inputs with `data-reload-on-enable`: turning them on reloads the active Kick tab. Currently that's Turbo switching, because a page that ran without it already holds failed ad SDK tags and a stuck PAL load, and the Ad blocker, because the playing stream's token was fetched at load. MAIN-world hooks are always installed at `document_start` and just check their setting, which is what lets the other features turn on without a reload.

## Backup file format

```json
{ "app": "kick-tools", "version": "1.4.0", "exportedAt": "…", "settings": { "qualityLock": false, "blockedCategories": ["Minecraft"], "…": "…" } }
```

Quality lock and Keep quality in background are off on the home page (`/`): the featured-stream preview plays at whatever Kick's auto mode chooses. Both switch back on after an SPA navigation to a channel (`onRouteChange`).
