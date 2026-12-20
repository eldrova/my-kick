const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const repo = require('node:path').resolve(__dirname, '..');
const source = fs.readFileSync(`${repo}/src/content/blocking.js`, 'utf8');
const shared = fs.readFileSync(`${repo}/src/shared/settings.js`, 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 90));
function card(slug, name, marker = true) {
  return `<div ${marker ? 'data-testid="category-card-root"' : ''}>
    <a href="/category/${slug}" aria-hidden="true" tabindex="-1" style="position:absolute;z-index:-10"></a>
    <a href="https://kick.com/category/${slug}?sort=popular"><picture><img alt="${name}"></picture></a>
    <h3>${name}</h3><a href="/browse?tags=Action">Action</a></div>`;
}
async function setup(html, overrides = {}, path = '/browse/categories') {
  const dom = new JSDOM(`<html><body>${html}</body></html>`, { url: `https://kick.com${path}`, runScripts: 'outside-only' });
  let settings = { ...overrides };
  const listeners = [];
  const win = dom.window;
  win.chrome = { storage: {
    local: { get: async () => ({ settings: structuredClone(settings) }), set: async value => {
      settings = structuredClone(value.settings);
      for (const listener of listeners) listener({ settings: { newValue: settings } }, 'local');
    } },
    onChanged: { addListener: fn => listeners.push(fn) }
  } };
  win.ktFollows = { ready: Promise.resolve(), peek: () => [], get: async () => [], onChange() {} };
  win.eval(`${shared}\n${source}`);
  await tick();
  return { dom, win, doc: win.document, getSettings: () => settings,
    refreshSettings: () => listeners.forEach(fn => fn({ settings: { newValue: structuredClone(settings) } }, 'local')),
    setSettings: async patch => { await win.chrome.storage.local.set({ settings: { ...settings, ...patch } }); await tick(); } };
}
test('new decorative overlay never hosts the button; clicking saves the name and does not navigate', async () => {
  const c = await setup(`<section>${card('just-chatting', 'Just Chatting')}${card('valorant', 'VALORANT')}</section>`);
  try {
    const root = c.doc.querySelector('[data-testid]');
    const button = root.querySelector('button');
    assert.equal(button.parentElement, root);
    assert.equal(button.closest('[aria-hidden="true"]'), null);
    const event = new c.win.MouseEvent('click', { bubbles: true, cancelable: true });
    button.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    await tick();
    assert.deepEqual(c.getSettings().blockedCategories, ['Just Chatting']);
    assert.equal(root.hasAttribute('data-kt-blocked'), true);
    assert.equal(c.doc.querySelectorAll('[data-kt-blocked]').length, 1);
    assert.equal(c.win.location.pathname, '/browse/categories');
  } finally { c.dom.window.close(); }
});
test('fallback survives removed testids, changed classes/tags and absolute category URLs without hiding the grid', async () => {
  const html = `<nav><a href="/category/nav">Nav</a></nav><section id="catalog">${card('one', 'One', false).replaceAll('h3', 'h4')}${card('two', 'Two', false)}</section>`;
  const c = await setup(html, { blockedCategories: ['One'] });
  try {
    assert.equal(c.doc.querySelectorAll('button.kt-block-btn').length, 2);
    assert.equal(c.doc.querySelector('nav button'), null);
    assert.equal(c.doc.querySelector('#catalog').hasAttribute('data-kt-blocked'), false);
    assert.equal(c.doc.querySelectorAll('[data-kt-blocked]').length, 1);
    assert.equal(c.doc.querySelector('[data-kt-blocked] h4').textContent, 'One');
  } finally { c.dom.window.close(); }
});
test('image alt and old span names are fallbacks when headings are absent', async () => {
  const c = await setup(`<section>${card('image', 'Image Name').replace('<h3>Image Name</h3>', '')}${card('legacy', 'Legacy').replace('<h3>Legacy</h3>', '<span data-testid="category-Legacy"><b>Legacy</b></span>')}</section>`);
  try {
    assert.deepEqual(Array.from(c.doc.querySelectorAll('button'), b => b.title), ["Block Image Name (My'Kick Chrome Extension)", "Block Legacy (My'Kick Chrome Extension)"]);
  } finally { c.dom.window.close(); }
});
test('a whole-card anchor is discovered and keyboard/native click navigation is prevented', async () => {
  const c = await setup('<section><a href="/category/whole"><img alt="Whole"><h2>Whole</h2></a></section>');
  try {
    const button = c.doc.querySelector('button');
    assert.ok(button);
    const event = new c.win.MouseEvent('click', { bubbles: true, cancelable: true });
    button.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    await tick();
    assert.deepEqual(c.getSettings().blockedCategories, ['Whole']);
  } finally { c.dom.window.close(); }
});
test('lazy-loaded and recycled cards keep one button with the current category name', async () => {
  const c = await setup(`<section>${card('old', 'Old', false)}</section>`);
  try {
    const section = c.doc.querySelector('section');
    section.insertAdjacentHTML('beforeend', card('added', 'Added', false));
    await tick();
    assert.equal(section.querySelectorAll('button').length, 2);
    const first = section.firstElementChild;
    first.querySelector('h3').firstChild.data = 'New';
    for (const a of first.querySelectorAll('a[href*="/category/"]')) a.setAttribute('href', '/category/new');
    await tick();
    assert.equal(first.querySelector('button').title, "Block New (My'Kick Chrome Extension)");
    assert.equal(first.querySelectorAll('button').length, 1);
    first.querySelector('button').click();
    await tick();
    assert.deepEqual(c.getSettings().blockedCategories, ['New']);
  } finally { c.dom.window.close(); }
});
test('settings remove buttons and restore blocked cards without a page reload', async () => {
  const c = await setup(card('one', 'One'), { blockedCategories: ['One'] });
  try {
    await c.setSettings({ showBlockButtons: false });
    assert.equal(c.doc.querySelectorAll('button').length, 0);
    assert.equal(c.doc.querySelectorAll('[data-kt-blocked]').length, 1);
    await c.setSettings({ blockCategories: false, showBlockButtons: true });
    assert.equal(c.doc.querySelectorAll('[data-kt-blocked]').length, 0);
    assert.equal(c.doc.querySelectorAll('button').length, 0);
    await c.setSettings({ blockCategories: true, blockedCategories: [] });
    assert.equal(c.doc.querySelectorAll('button').length, 1);
  } finally { c.dom.window.close(); }
});
test('two rapid block clicks preserve both category entries', async () => {
  const c = await setup(`<section>${card('one', 'One')}${card('two', 'Two')}</section>`);
  try {
    for (const button of c.doc.querySelectorAll('button')) button.click();
    await tick();
    assert.deepEqual(c.getSettings().blockedCategories, ['One', 'Two']);
  } finally { c.dom.window.close(); }
});
test('streamer buttons retain their cover host and save to blockedStreamers', async () => {
  const c = await setup('<div data-testid="livestream-results-card"><a data-testid="media-card-thumbnail" href="/someone"><img alt="Stream title"></a><a href="/someone"><img alt="Someone"></a><a href="/category/one">One</a></div>', { keepFollowedInBlockedCategories: false }, '/browse');
  try {
    const button = c.doc.querySelector('button');
    assert.equal(button.parentElement.getAttribute('data-testid'), 'media-card-thumbnail');
    button.click();
    await tick();
    assert.deepEqual(c.getSettings().blockedStreamers, ['Someone']);
    assert.deepEqual(c.getSettings().blockedCategories, []);
  } finally { c.dom.window.close(); }
});
test('first insertion waits for badge CSS and already has the correct inset when layout offsets are zero', async () => {
  const html = card('one', 'One').replace('<picture><img alt="One"></picture>', '<div class="artwork"><picture><img alt="One"></picture><div class="viewer"><span data-testid="live-status-dot"></span><span title="123">123</span></div></div>');
  const c = await setup(html);
  try {
    assert.equal(c.doc.querySelector('button'), null);
    const insertions = [];
    const observer = new c.win.MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node.matches?.('button.kt-block-btn')) insertions.push({ top: node.style.top, height: node.style.height });
      }
    });
    observer.observe(c.doc, { subtree: true, childList: true });
    const style = c.doc.createElement('style');
    style.textContent = '.artwork { position:relative } .viewer { position:absolute;top:6px;left:6px;height:20px;width:60px }';
    c.doc.head.appendChild(style);
    await tick();
    assert.equal(c.doc.querySelector('.viewer').offsetTop, 0); // no layout engine: CSS must win over offsets
    assert.deepEqual(insertions, [{ top: '6px', height: '20px' }]);
    assert.equal(c.doc.querySelector('button').parentElement.className, 'artwork');
    observer.disconnect();
  } finally { c.dom.window.close(); }
});
test('DOM and stale settings refreshes never restore a card while its block write is pending', async () => {
  const c = await setup(card('one', 'One'));
  try {
    let release;
    const save = c.win.chrome.storage.local.set;
    c.win.chrome.storage.local.set = value => new Promise(resolve => { release = async () => { await save(value); resolve(); }; });
    const root = c.doc.querySelector('[data-testid="category-card-root"]');
    const changes = [];
    const observer = new c.win.MutationObserver(records => {
      for (const record of records) if (record.attributeName === 'data-kt-blocked') changes.push(root.hasAttribute('data-kt-blocked'));
    });
    observer.observe(root, { attributes: true });
    root.querySelector('button').click();
    await tick();
    c.doc.body.appendChild(c.doc.createElement('span'));
    c.refreshSettings();
    await tick();
    assert.equal(root.hasAttribute('data-kt-blocked'), true);
    assert.ok(changes.length >= 1);
    assert.ok(changes.every(Boolean), 'must not hide, show, then hide again');
    assert.equal(c.getSettings().blockedCategories, undefined);
    await release();
    await tick();
    assert.deepEqual(c.getSettings().blockedCategories, ['One']);
    assert.equal(root.hasAttribute('data-kt-blocked'), true);
    observer.disconnect();
  } finally { c.dom.window.close(); }
});
function streamCard(slug, { name = slug, shown, titleAttr = true, legacy = false, category = 'Just Chatting' } = {}) {
  const titleLink = legacy
    ? `<a title="${name}" href="/${slug}">${name}</a><a title="${shown}" href="/${slug}">${shown}</a>`
    : `<span><span>${name}</span></span><a ${titleAttr ? `title="${shown}"` : ''} href="/${slug}"><h3>${shown}</h3></a>`;
  return `<div data-testid="livestream-results-card"><a data-card-link="true" aria-hidden="true" href="/${slug}"></a>
    <a data-testid="media-card-thumbnail" href="/${slug}"><img alt=""></a>
    <div><img alt="">${titleLink}<a href="/category/${category.toLowerCase().replace(/ /g, '-')}"><span>${category}</span></a><button disabled>Turkish</button></div></div>`;
}
const titleSettings = (words) => ({ blockTitles: true, blockedTitleWords: words, keepFollowedInBlockedCategories: false });
const hiddenSlugs = (doc) => Array.from(doc.querySelectorAll('[data-kt-blocked] [data-testid="media-card-thumbnail"]'), a => a.getAttribute('href'));
const postTitles = async (c, titles) => {
  c.win.dispatchEvent(new c.win.MessageEvent('message', { source: c.win, data: { source: 'kick-tools', dir: 'to-bridge', type: 'stream-titles', titles } }));
  await tick();
};
test('hide by title: current markup with a single a[title] + h3, name in a span and empty alts', async () => {
  const html = streamCard('vantesaint', { shown: 'tünayzin 🌀 | !rank !dc' }) + streamCard('other', { shown: 'Calm evening', titleAttr: false });
  const c = await setup(html, titleSettings(['TÜNAYZİN']), '/browse');
  try {
    assert.deepEqual(hiddenSlugs(c.doc), ['/vantesaint']);
  } finally { c.dom.window.close(); }
});
test('hide by title: a heading alone (no title attribute) is enough', async () => {
  const c = await setup(streamCard('a', { shown: 'KUMAR gecesi', titleAttr: false }), titleSettings(['kumar']), '/browse');
  try {
    assert.deepEqual(hiddenSlugs(c.doc), ['/a']);
  } finally { c.dom.window.close(); }
});
test('hide by title: translated cards match the original title from the page data, by slug only', async () => {
  const html = streamCard('purplebixi', { shown: 'NEWS BULLETIN - HEADLINES' }) + streamCard('levo', { shown: 'FARMING THE SLOTS' });
  const c = await setup(html, titleSettings(['gündem']), '/browse');
  try {
    assert.deepEqual(hiddenSlugs(c.doc), []);
    // An entry for a slug that is not on the page must not affect any card.
    await postTitles(c, [['someoneelse', 'GÜNDEM']]);
    assert.deepEqual(hiddenSlugs(c.doc), []);
    await postTitles(c, [['PurpleBixi', ['İMAMOĞLU - GÜNDEM - HABERLER', 'PurpleBixi']], ['levo', 'FARM SLOTU ARIYORUZ']]);
    assert.deepEqual(hiddenSlugs(c.doc), ['/purplebixi']);
  } finally { c.dom.window.close(); }
});
test('hide by title: legacy two-link markup still works', async () => {
  const c = await setup(streamCard('old', { name: 'OldName', shown: 'Slot zamanı', legacy: true }), titleSettings(['slot']), '/browse');
  try {
    assert.deepEqual(hiddenSlugs(c.doc), ['/old']);
  } finally { c.dom.window.close(); }
});
test('hide by title: words only in the streamer name or category do not hide the card', async () => {
  const html = streamCard('kumarci', { name: 'Kumarci', shown: 'Sohbet', legacy: true }) +
    streamCard('b', { name: 'B', shown: 'Sohbet', category: 'Slots' });
  const c = await setup(html, titleSettings(['kumarci', 'slots']), '/browse');
  try {
    assert.deepEqual(hiddenSlugs(c.doc), []);
  } finally { c.dom.window.close(); }
});
test('stream-titles collects original titles from React props and livestream API responses', async () => {
  const common = fs.readFileSync(`${repo}/src/inject/common.js`, 'utf8');
  const inject = fs.readFileSync(`${repo}/src/inject/stream-titles.js`, 'utf8');
  const dom = new JSDOM('<html><body></body></html>', { url: 'https://kick.com/browse', runScripts: 'outside-only' });
  const win = dom.window;
  try {
    const body = { data: { livestreams: [{ title: 'API başlığı', translated_title: 'API title', channel: { slug: 'ApiUser' } }] } };
    win.fetch = async () => ({ ok: true, clone: () => ({ json: async () => body }) });
    const messages = [];
    win.addEventListener('message', e => { if (e.data?.type === 'stream-titles') messages.push(...e.data.titles); });
    win.eval(common);
    win.eval(inject);
    const a = win.document.createElement('a');
    a.setAttribute('href', '/vantesaint');
    const stale = { memoizedProps: { livestream: { title: 'Eski', channel: { slug: 'someone-else' } } } };
    const parent = { memoizedProps: { livestream: { title: 'Orijinal başlık', translatedTitle: 'Original title', channel: { slug: 'vantesaint', username: 'VanteSaint' } } }, alternate: stale };
    a['__reactFiber$test'] = { memoizedProps: { href: '/vantesaint', children: 'x' }, return: { memoizedProps: {}, return: parent } };
    win.document.body.appendChild(a);
    await win.fetch('https://web.kick.com/api/v1/livestreams?limit=24');
    await tick(); await tick(); await tick();
    assert.deepEqual(JSON.parse(JSON.stringify(Object.fromEntries(messages))), { apiuser: ['API başlığı', ''], vantesaint: ['Orijinal başlık', 'VanteSaint'] });
  } finally { win.close(); }
});
test('streamer name: display name is read from a plain span when avatar alts are empty', async () => {
  const c = await setup(streamCard('rraenee', { name: 'RRaenee', shown: 'Sohbet' }), { keepFollowedInBlockedCategories: false }, '/browse');
  try {
    const button = c.doc.querySelector('button.kt-block-btn');
    assert.equal(button.title, "Block RRaenee (My'Kick Chrome Extension)");
    button.click();
    await tick();
    assert.deepEqual(c.getSettings().blockedStreamers, ['RRaenee']);
    assert.deepEqual(hiddenSlugs(c.doc), ['/rraenee']);
  } finally { c.dom.window.close(); }
});
test('streamer name: page data supplies the name when the card does not show it; mismatched data is ignored', async () => {
  const html = streamCard('kendinemuzisyen', { name: '', shown: 'KCP' }) + streamCard('jimjii', { name: '', shown: 'x' });
  const c = await setup(html, { keepFollowedInBlockedCategories: false }, '/browse');
  try {
    assert.deepEqual(Array.from(c.doc.querySelectorAll('button.kt-block-btn'), b => b.getAttribute('aria-label')), ['Block kendinemuzisyen', 'Block jimjii']);
    await postTitles(c, [['kendinemuzisyen', ['KCP', 'KendineMuzisyen']], ['jimjii', ['x', 'SomeoneElse']]]);
    assert.deepEqual(Array.from(c.doc.querySelectorAll('button.kt-block-btn'), b => b.getAttribute('aria-label')), ['Block KendineMuzisyen', 'Block jimjii']);
  } finally { c.dom.window.close(); }
});
test('streamer name: typed names match slugs regardless of case, punctuation and Turkish dotless i', async () => {
  const html = streamCard('kendinemuzisyen', { name: 'KendineMuzisyen', shown: 'a' }) + streamCard('baris-tv', { name: 'baris_tv', shown: 'b' }) + streamCard('other', { shown: 'c' });
  const c = await setup(html, { blockedStreamers: ['kendine muzisyen', 'Barış TV'], keepFollowedInBlockedCategories: false }, '/browse');
  try {
    assert.deepEqual(hiddenSlugs(c.doc), ['/kendinemuzisyen', '/baris-tv']);
  } finally { c.dom.window.close(); }
});
test('route-aware: no page observer off Browse; entering Browse by SPA navigation adds the buttons', async () => {
  const dom = new JSDOM('<html><body><main></main></body></html>', { url: 'https://kick.com/somechannel', runScripts: 'outside-only' });
  const win = dom.window;
  try {
    let settings = {};
    win.chrome = { storage: { local: { get: async () => ({ settings }), set: async v => { settings = v.settings; } }, onChanged: { addListener() {} } } };
    win.ktFollows = { ready: Promise.resolve(), peek: () => [], get: async () => [], onChange() {} };
    win.navigation = new win.EventTarget();
    win.eval(`${shared}\n${source}`);
    await tick();
    const main = win.document.querySelector('main');
    main.innerHTML = `<section>${card('one', 'One')}</section>`;
    await tick();
    assert.equal(win.document.querySelectorAll('button.kt-block-btn').length, 0, 'not on Browse: nothing to do');
    win.history.pushState({}, '', '/browse/categories');
    win.navigation.dispatchEvent(new win.Event('currententrychange'));
    await tick();
    assert.equal(win.document.querySelectorAll('button.kt-block-btn').length, 1);
    main.insertAdjacentHTML('beforeend', card('two', 'Two'));
    await tick();
    assert.equal(win.document.querySelectorAll('button.kt-block-btn').length, 2, 'observing while on Browse');
    win.history.pushState({}, '', '/somechannel');
    win.navigation.dispatchEvent(new win.Event('currententrychange'));
    await tick();
    main.insertAdjacentHTML('beforeend', card('three', 'Three'));
    await tick();
    assert.equal(win.document.querySelectorAll('button.kt-block-btn').length, 0, 'buttons are removed off Browse and new cards are not watched');
  } finally { win.close(); }
});
function homeCategory(name, tags = 'IRL') {
  return `<div class="cell"><button class="home-card"><div><div class="art"><div aria-hidden="true"><span></span></div>
    <div class="panel"><div><img alt="${name}"><img alt="${name}"></div><div aria-hidden="true"></div>
    <div class="viewer"><div data-testid="live-status-dot"></div><span>398.6K</span></div></div></div>
    <div><div><span data-testid="category-${name}">${name}</span></div><div><span>${tags}</span></div></div></div></button></div>`;
}
const homeStyle = '<style>.panel{position:relative}.viewer{position:absolute;top:6px;left:6px;height:20px}</style>';
test('home page: category button cards get the badge-aligned × and blocked ones hide their whole grid cell', async () => {
  const html = `${homeStyle}<h2>Just Chatting</h2><section id="cats">${homeCategory('Just Chatting')}${homeCategory('IRL')}</section>`;
  const c = await setup(html, { blockedCategories: ['irl'] }, '/');
  try {
    const cells = c.doc.querySelectorAll('#cats > .cell');
    assert.equal(cells[1].hasAttribute('data-kt-blocked'), true);
    assert.equal(cells[0].hasAttribute('data-kt-blocked'), false);
    assert.equal(c.doc.querySelector('#cats').hasAttribute('data-kt-blocked'), false);
    const button = cells[0].querySelector('button.kt-block-btn');
    assert.equal(button.parentElement.className, 'panel');
    assert.equal(button.title, "Block Just Chatting (My'Kick Chrome Extension)");
    assert.equal(button.getAttribute('aria-label'), 'Block Just Chatting');
    assert.deepEqual({ top: button.style.top, right: button.style.right, height: button.style.height }, { top: '6px', right: '6px', height: '20px' });
    let outerClicks = 0;
    cells[0].querySelector('button.home-card').addEventListener('click', () => outerClicks++);
    const event = new c.win.MouseEvent('click', { bubbles: true, cancelable: true });
    button.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    assert.equal(outerClicks, 0, 'the card itself must not react');
    await tick();
    assert.deepEqual(c.getSettings().blockedCategories, ['irl', 'Just Chatting']);
    assert.equal(cells[0].hasAttribute('data-kt-blocked'), true);
  } finally { c.dom.window.close(); }
});
test('home page: stream cards get buttons and are hidden for blocked categories and titles', async () => {
  const html = streamCard('a', { shown: 'Sohbet', category: 'IRL' }) + streamCard('b', { shown: 'KUMAR gecesi' }) + streamCard('c', { shown: 'Oyun' });
  const c = await setup(html, { blockedCategories: ['IRL'], blockedTitleWords: ['kumar'], keepFollowedInBlockedCategories: false }, '/');
  try {
    assert.deepEqual(hiddenSlugs(c.doc), ['/a', '/b']);
    assert.equal(c.doc.querySelectorAll('[data-testid="livestream-results-card"] button.kt-block-btn').length, 3);
  } finally { c.dom.window.close(); }
});
test('category page: stream buttons and title/streamer blocks work; the page\'s own blocked category does not empty it', async () => {
  const html = streamCard('x', { shown: 'KUMAR', category: 'Grand Theft Auto V' }) + streamCard('y', { shown: 'Sohbet', category: 'Grand Theft Auto V' }) + streamCard('z', { shown: 'RP', category: 'Grand Theft Auto V' });
  const c = await setup(html, { blockedCategories: ['Grand Theft Auto V'], blockedStreamers: ['z'], blockedTitleWords: ['kumar'], keepFollowedInBlockedCategories: false }, '/category/grand-theft-auto-v');
  try {
    assert.deepEqual(hiddenSlugs(c.doc), ['/x', '/z']);
    assert.equal(c.doc.querySelectorAll('button.kt-block-btn').length, 3);
    c.doc.querySelector('[href="/y"] button.kt-block-btn').click();
    await tick();
    assert.deepEqual(c.getSettings().blockedStreamers, ['z', 'y']);
    assert.deepEqual(hiddenSlugs(c.doc), ['/x', '/y', '/z']);
  } finally { c.dom.window.close(); }
});
test('home page: mutations in the featured carousel chat do not trigger an update', async () => {
  const html = `<div data-testid="carousel"><div id="chatroom-messages"></div></div>${streamCard('a', { shown: 'x' })}`;
  const c = await setup(html, { keepFollowedInBlockedCategories: false }, '/');
  try {
    await tick(); // let the follow-up update from inserting the button settle
    const card = c.doc.querySelector('[data-testid="livestream-results-card"]');
    card.setAttribute('data-kt-blocked', ''); // stale state only an update would fix
    c.doc.getElementById('chatroom-messages').insertAdjacentHTML('beforeend', '<div>new chat message</div>');
    await tick();
    assert.equal(card.hasAttribute('data-kt-blocked'), true, 'chat mutation ignored');
    c.doc.body.appendChild(c.doc.createElement('span'));
    await tick();
    assert.equal(card.hasAttribute('data-kt-blocked'), false, 'other mutations still update');
  } finally { c.dom.window.close(); }
});
test('home page: a blocked stream hides its whole wrapper cell, so no empty slot is left', async () => {
  const cell = (slug, category) => `<div class="cell">${streamCard(slug, { shown: 'x', category })}</div>`;
  const c = await setup(`<section><div id="row">${cell('a', 'IRL')}${cell('b', 'Oyun')}</div></section>`, { blockedCategories: ['IRL'], keepFollowedInBlockedCategories: false }, '/');
  try {
    const cells = c.doc.querySelectorAll('#row > .cell');
    assert.equal(cells[0].hasAttribute('data-kt-blocked'), true);
    assert.equal(cells[0].firstElementChild.hasAttribute('data-kt-blocked'), false);
    assert.equal(cells[1].hasAttribute('data-kt-blocked'), false);
    assert.equal(c.doc.getElementById('row').hasAttribute('data-kt-blocked'), false);
  } finally { c.dom.window.close(); }
});
test('a wrapper that held only a blocked card is shown again once more cards arrive', async () => {
  const c = await setup(`<section><div id="row">${streamCard('a', { shown: 'x', category: 'IRL' })}</div></section>`, { blockedCategories: ['IRL'], keepFollowedInBlockedCategories: false }, '/');
  try {
    const row = c.doc.getElementById('row');
    assert.equal(row.hasAttribute('data-kt-blocked'), true, 'single-card wrapper is the cell');
    row.insertAdjacentHTML('beforeend', streamCard('b', { shown: 'y', category: 'Oyun' }));
    await tick();
    assert.equal(row.hasAttribute('data-kt-blocked'), false);
    assert.deepEqual(hiddenSlugs(c.doc), ['/a']);
    assert.equal(row.children[1].getBoundingClientRect && row.children[1].hasAttribute('data-kt-blocked'), false);
  } finally { c.dom.window.close(); }
});
test('home carousel: cells after a hidden one move left even though Kick pins each to a grid column', async () => {
  const cell = (n, slug, category) => `<div class="cell" style="grid-column: ${n};">${streamCard(slug, { shown: 'x', category })}</div>`;
  const html = `<section id="row"><div class="spacer" style="grid-column: 1;"></div>${cell(1, 'a', 'Oyun')}${cell(2, 'b', 'IRL')}${cell(3, 'c', 'Oyun')}${cell(4, 'd', 'Oyun')}</section>`;
  const c = await setup(html, { blockedCategories: ['IRL'], keepFollowedInBlockedCategories: false }, '/');
  try {
    const row = c.doc.getElementById('row');
    const cols = () => Array.from(row.children, el => el.hasAttribute('data-kt-blocked') ? 'hidden' : el.style.getPropertyValue('--kt-col'));
    assert.equal(row.hasAttribute('data-kt-reflow'), true);
    assert.deepEqual(cols(), ['1', '1', 'hidden', '2', '3']);
    assert.match(row.children[3].getAttribute('style'), /grid-column: 3/, "Kick's own inline column is untouched");
    await c.setSettings({ blockedCategories: [] });
    assert.equal(row.hasAttribute('data-kt-reflow'), false);
    assert.deepEqual(cols(), ['', '', '', '', '']);
  } finally { c.dom.window.close(); }
});
test('steady state: unrelated DOM changes cause no layout reads; a resize re-measures the badge buttons', async () => {
  const html = card('one', 'One').replace('<picture><img alt="One"></picture>', '<div class="artwork"><picture><img alt="One"></picture><div class="viewer"><span data-testid="live-status-dot"></span><span title="123">123</span></div></div>');
  const style = '<style>.artwork { position:relative } .viewer { position:absolute;top:6px;left:6px;height:20px;width:60px }</style>';
  const c = await setup(style + html + streamCard('s', { shown: 'x' }), {}, '/');
  try {
    await tick();
    assert.equal(c.doc.querySelectorAll('button.kt-block-btn').length, 2);
    let reads = 0;
    const orig = c.win.getComputedStyle;
    c.win.getComputedStyle = (...a) => { reads++; return orig.apply(c.win, a); };
    c.doc.body.appendChild(c.doc.createElement('span'));
    await tick();
    assert.equal(reads, 0, 'no getComputedStyle for already placed buttons and checked hosts');
    c.doc.querySelector('.viewer').style.top = '9px';
    c.win.dispatchEvent(new c.win.Event('resize'));
    await tick();
    assert.ok(reads > 0);
    assert.equal(c.doc.querySelector('[data-testid="category-card-root"] button.kt-block-btn').style.top, '9px');
  } finally { c.dom.window.close(); }
});
test('deleted messages: script marks the row and label (no unconstrained :has), and unmarks recycled rows', async () => {
  const styler = fs.readFileSync(`${repo}/src/content/chat-deleted-style.js`, 'utf8');
  const dom = new JSDOM('<html><head></head><body><div id="chat"></div></body></html>', { url: 'https://kick.com/somechannel', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window;
  try {
    win.chrome = { storage: { local: { get: async () => ({ settings: { keepDeletedMessages: true } }) }, onChanged: { addListener() {} } } };
    win.eval(`${shared}\n${styler}`);
    await tick();
    const css = win.document.querySelector('style').textContent;
    assert.doesNotMatch(css, /(^|[\s}])html\.kt-keep-deleted :has\(/, 'no :has() with an unconstrained subject');
    const row = (id, inner) => `<div data-index="${id}"><div class="group"><div class="line" id="l${id}"><span>badge</span><span>user</span><span>: </span><span class="text-neutral leading-[1.55]">${inner}</span></div></div></div>`;
    const chat = win.document.getElementById('chat');
    chat.insertAdjacentHTML('beforeend', row(1, '<span class="line-through">bad</span><span class="font-semibold"> (Deleted)</span>') + row(2, '<span class="line-through">x</span><span class="font-semibold"> (Banned)</span>') + row(3, '<span>hello</span>'));
    await tick();
    const l = id => win.document.getElementById('l' + id);
    assert.equal(l(1).classList.contains('kt-deleted-row'), true);
    assert.equal(l(1).querySelector('.font-semibold').classList.contains('kt-deleted-label'), true);
    assert.equal(l(2).classList.contains('kt-deleted-row'), true, 'banned rows are dimmed too, as before');
    assert.equal(l(2).querySelector('.font-semibold').classList.contains('kt-deleted-label'), false);
    assert.equal(l(3).classList.contains('kt-deleted-row'), false);
    // the virtualized list reuses row 1 for a normal message
    const msg = l(1).querySelector('.leading-\\[1\\.55\\]');
    msg.replaceChildren(win.document.createTextNode('normal message'));
    await tick();
    assert.equal(l(1).classList.contains('kt-deleted-row'), false);
  } finally { win.close(); }
});
// Kick's redesigned category card (Dec 2026): the artwork isn't a link, the
// name links from an <h3>, and the viewer badge and a hover-only Follow heart
// are direct children of the card root.
function nextCard(slug, name) {
  return `<div data-testid="category-card-next-root" style="position:relative">
    <div data-thumbnail="true"><div><img alt=""></div></div>
    <h3><a data-testid="category-card-link-${slug}" href="/category/${slug}">${name}</a></h3>
    <div data-nosnippet="true" style="position:absolute;top:8px;left:8px;height:20px"><div data-testid="live-status-dot"></div><span title="353049">353K</span></div>
    <button aria-label="Follow ${name}" type="button" class="size-7 rounded-full group-hover/card:opacity-100 pointer-fine:opacity-0 absolute top-2 right-2" data-scope="button" data-part="root" data-slot="button" data-variant="transparent-inverse" data-size="sm" data-icon-only="true" style="position:absolute;top:8px;right:8px;width:28px;height:28px"></button>
  </div>`;
}
test('redesigned category card: × copies the Follow heart (classes, size, hover) and sits right below it', async () => {
  const c = await setup(`<section>${nextCard('just-chatting', 'Just Chatting')}${nextCard('irl', 'IRL')}</section>`);
  try {
    const roots = c.doc.querySelectorAll('[data-testid="category-card-next-root"]');
    assert.equal(c.doc.querySelectorAll('button.kt-block-btn').length, 2);
    const heart = roots[0].querySelector('button[aria-label^="Follow"]');
    const btn = roots[0].querySelector('button.kt-block-btn');
    assert.equal(btn.parentElement, roots[0]);
    assert.equal(btn.title, "Block Just Chatting (My'Kick Chrome Extension)");
    assert.equal(btn.className, `${heart.className} kt-block-btn`);
    for (const name of ['data-scope', 'data-part', 'data-slot', 'data-variant', 'data-size', 'data-icon-only']) {
      assert.equal(btn.getAttribute(name), heart.getAttribute(name), name);
    }
    assert.equal(btn.hasAttribute('data-kt-mirror'), true);
    assert.equal(btn.style.top, '40px'); // heart top 8px + 28px + 4px gap
    assert.equal(btn.style.right, '');
    assert.equal(btn.style.width, '');
    btn.click();
    await tick();
    assert.deepEqual(c.getSettings().blockedCategories, ['Just Chatting']);
    assert.equal(roots[0].hasAttribute('data-kt-blocked'), true);
    assert.equal(roots[1].hasAttribute('data-kt-blocked'), false);
  } finally { c.dom.window.close(); }
});
