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
    assert.deepEqual(Array.from(c.doc.querySelectorAll('button'), b => b.title), ['Block Image Name', 'Block Legacy']);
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
    assert.equal(first.querySelector('button').title, 'Block New');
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
