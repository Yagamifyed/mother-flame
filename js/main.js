import { APP_NAME, KEYS, REPO, INBOX, CALENDAR, THISWEEK, TASKS, PEOPLE, JOURNAL, HEALTH, TELL_SMO, DAILIES, RULES, ACTIVITY, LAB, SECTIONS, HIDDEN } from './config.js?v=1798232679';
import { Vault } from './vault.js?v=1798232679';
import { GitHubBackend, FolderBackend, DeviceBackend } from './backends.js?v=1798232679';
import * as md from './md.js?v=1798232679';
import * as coll from './coll.js?v=1798232679';
import { renderMarkdown, hydrateImages, renderInline, resolveLink, AUDIO, TAG, noteBlocks, blockToMarkdown } from './render.js?v=1798232679';
import { parseCapture, iso, addDays, dayLabel, longDate, weekday } from './dates.js?v=1798232679';
import { merge3, lineAfter } from './merge.js?v=1798232679';

const vault = new Vault();
const $ = (sel, root = document) => root.querySelector(sel);

// ---------- tiny DOM helper ----------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'value') el.value = v; // a textarea ignores the value attribute
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k.nodeType ? k : String(k));
  return el;
}

// ---------- settings & ui state ----------
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
let settings = load(KEYS.settings, {});
const ui = load(KEYS.ui, { open: {} });
// Completed is folded again whenever a page is left or the app opens (Levin, 29 Nov 2026: "sometimes the completed list is
// just open randomly. make sure this does not happen"): it was remembered on the device for good, so one tap, even by
// accident, kept it open on every later visit. Now it stays open only while that page is in front.
const doneOpen = new Set();
const toggleDone = (k) => { if (doneOpen.has(k)) doneOpen.delete(k); else doneOpen.add(k); if (leaving) stale = true; else renderMain(); };
if (ui.showDone) { delete ui.showDone; try { localStorage.setItem(KEYS.ui, JSON.stringify(ui)); } catch {} }
let usualQ = '';  // what is typed in Usual items' Find field (kept across redraws)
const saveUi = () => store(KEYS.ui, ui);
const getPref = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
const setPref = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
const isDark = () => { const t = getPref(KEYS.theme, 'auto'); return t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches); };
function applyTheme() {
  const t = getPref(KEYS.theme, 'auto');
  if (t === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  const dark = isDark();
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', dark ? '#151515' : '#f3f3f3'));
}
applyTheme();
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

const stem = (path) => path.split('/').pop().replace(/\.md$/i, '');
// `title:` in the frontmatter shows a list under another name while its file keeps its own (others read it by path)
// Inbox.md is the Filer's file: it is called the Filer everywhere, and its links open the Filer
// the pad (Inbox.md): where a card waits until Levin files it by hand; nothing files it for him (Levin, 17 Dec 2026)
const PAD = 'Filer';
const title = (path) => (path === INBOX ? PAD : md.splitFrontmatter((typeof vault !== 'undefined' && vault.read(path)) || '').data.title || stem(path));
const section = (path) => (path.includes('/') ? path.split('/')[0] : '');
const fileHref = (path) => (path === INBOX ? '#/' : `#/f/${encodeURIComponent(path)}`);
const update = (path, fn) => { const t = vault.read(path) ?? ''; const n = fn(t); if (n !== t) { vault.write(path, n); nameYouTube(path, n); } };
// a bare YouTube link in anything with a tick box gets the video's title at once (Levin, 11 Nov 2026: "I want to always
// know what video it is I am linking"), as [Title (channel) — YouTube](url), the way tools/link_title.py names links
// each night. YouTube's public oEmbed answers this page directly; no login. Lists other tools read as plain links are left.
const LINK_SKIP = ['Watch List', 'Artist of the Month', 'Museum Posts'];
const YT = /(?<![(\[<"'=/])\bhttps?:\/\/(?:www\.|m\.)?(?:youtube\.com|youtu\.be)\/[^\s<>\])"]+/g;
const ytAsked = new Set();
function nameYouTube(path, text) {
  if (!/\.md$/i.test(path) || !text.includes('youtu') || LINK_SKIP.includes(path.split('/').pop().replace(/\.md$/i, ''))) return;
  const ticks = text.split('\n').filter((l) => /^\s*- \[[ xX]\] /.test(l)).join('\n');
  for (const m of ticks.matchAll(YT)) {
    const url = m[0].replace(/[.,;:!?]+$/, '');
    if (ytAsked.has(url)) continue;
    ytAsked.add(url);
    fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(url)).then((r) => r.ok ? r.json() : null).then((d) => {
      let t = (d?.title || '').replace(/\s+/g, ' ').trim();
      if (!t) return;
      if (t.length > 90) t = t.slice(0, 89).replace(/\s+\S*$/, '') + '…';
      const label = `[${(t + (d.author_name ? ` (${d.author_name})` : '')).replace(/\[/g, '(').replace(/\]/g, ')')} — YouTube](${url})`;
      const bare = new RegExp(`(?<![(\\[<"'=/])${url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w/?#&=%~+-])`, 'g');
      update(path, (x) => x.split('\n').map((l) => /^\s*- \[[ xX]\] /.test(l) ? l.replace(bare, () => label) : l).join('\n'));
    }).catch(() => {});
  }
}
// the Watch List keeps plain links in the file (The Museum reads them so), but shows each as its site's name,
// "Transient" for https://www.transient.xyz/mint/… (Levin, 11 Nov 2026); editing still gives the address
const SHORT_LINKS = ['Lists/Watch List.md'];
const SITE_NAMES = { x: 'X', twitter: 'X', youtube: 'YouTube', youtu: 'YouTube', github: 'GitHub', superrare: 'SuperRare', objkt: 'objkt' };
function shortLinks(root) {
  if (!SHORT_LINKS.includes(route().path)) return;
  for (const a of root.querySelectorAll('a[href^="http"]')) {
    const href = a.getAttribute('href');
    if (a.textContent.trim() !== href && a.title !== href) continue;
    let host = ''; try { host = new URL(href).hostname.replace(/^(www|m|mobile)\./, ''); } catch { continue; }
    const base = host.split('.').slice(-2, -1)[0] || host;
    const label = SITE_NAMES[base] || base[0].toUpperCase() + base.slice(1);
    Object.assign(a.dataset, { md: href, label });
    a.textContent = label; a.title = href; a.classList.add('short-link');
  }
}
const isMobile = () => matchMedia('(max-width: 760px)').matches;
// Enter sends (a card, an answer); Shift+Enter starts a new line (Levin, 8 Nov 2026)
// on a touch screen the keyboard's tick always finishes: the iPhone's shift is often on by itself (capitals), and was
// read as Shift+Return, a new line (Levin, 17 Nov 2026). Shift+Return makes a new line only on a real keyboard
const TOUCH = matchMedia('(pointer: coarse)').matches;
// Return sends (files the card, saves the entry: what the button at the bottom right does); Shift+Return makes a new
// line in the text (Levin, 20 Nov 2026: "it should be shift+enter to add a new line, and enter to send")
const sendOnEnter = (fn) => (e) => { if (e.key === 'Enter' && (TOUCH || !e.shiftKey) && !e.isComposing) { e.preventDefault(); fn(e); } };
// in the entry sheets (logs, collections, payments) Return saves too, as the button at the bottom right does
document.addEventListener('keydown', (e) => {
  const f = e.target.closest?.('.log-sheet .log-field'); if (!f || e.key !== 'Enter' || e.isComposing) return;
  if (!TOUCH && e.shiftKey) return;  // Shift+Return: a new line in the text
  e.preventDefault(); e.stopPropagation(); f.closest('.log-sheet')?.querySelector('.ts-bar .send')?.click();
}, true);

// ---------- links out (Levin, 19 Nov 2026: "Twitter links should not open in-app. No link should open in-app") ----------
// In the home-screen app on the iPhone a link opened a browser sheet inside Mother Flame. There an X post goes to the X
// app (and to Safari if the app does not answer), every other link to Safari itself. Elsewhere a new tab, as before.
const STANDALONE = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let lastOut = { url: '', at: 0 };
function openOut(url) {
  // one tap, one opening (a press and its click can both arrive here)
  if (lastOut.url === url && Date.now() - lastOut.at < 1000) return; lastOut = { url, at: Date.now() };
  if (!(STANDALONE && IOS) || !/^https?:/i.test(url)) { open(url, '_blank', 'noopener'); return; }
  const safari = url.replace(/^http(s?):\/\//i, (m, s) => `x-safari-http${s}://`);
  const post = url.match(/^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/[^/?#]+\/status(?:es)?\/(\d+)/i);
  const user = !post && url.match(/^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/?(?:[?#]|$)/i);
  const app = post ? `twitter://status?id=${post[1]}` : user && !/^(home|search|explore|i|settings|messages|notifications)$/i.test(user[1]) ? `twitter://user?screen_name=${user[1]}` : null;
  if (!app) { location.href = safari; return; }
  let left = false; const gone = () => { left = true; };
  document.addEventListener('visibilitychange', gone, { once: true });
  location.href = app;
  setTimeout(() => { document.removeEventListener('visibilitychange', gone); if (!left && !document.hidden) location.href = safari; }, 1200);
}
// every other link out goes the same way (lists, notes, sheets, Lab), wherever it was drawn
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[href]'); if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey) return;
  if (!/^https?:/i.test(a.href) || new URL(a.href).origin === location.origin) return;
  if (a.closest('[contenteditable="true"]:focus')) return;
  e.preventDefault(); openOut(a.href);
});

// ---------- routing ----------
function route() {
  const hsh = decodeURIComponent(location.hash.slice(1) || '/');
  if (hsh.startsWith('/f/')) return hsh.slice(3) === INBOX ? { view: 'today' } : { view: 'file', path: hsh.slice(3) };
  if (hsh === '/settings') return { view: 'settings' };
  if (hsh === '/index') return { view: 'today', drawer: true };
  if (hsh === '/new') return { view: 'today', write: true };  // a link that opens the writing sheet (a Mac shortcut can open it)
  if (hsh === '/lab') return { view: 'today' };  // the Lab is the home page now, with the Filer in it (Levin, 8 Nov 2026)
  if (hsh === '/heartbeat') return { view: 'heartbeat' };
  if (hsh === '/questions') return { view: 'today' };  // no Questions page any more (Levin, 29 Nov 2026): Claude asks in Claude
  if (hsh === '/calendar') return { view: 'file', path: THISWEEK };  // no Calendar page: the calendar is in Week (Levin, 8 Nov 2026)
  if (hsh === '/day') return { view: 'day' };
  if (hsh === '/recent') return { view: 'recent' };
  if (hsh.startsWith('/sort/')) return { view: 'sort', path: hsh.slice(6) };
  if (hsh === '/people') return { view: 'people' };
  if (hsh.startsWith('/people/')) return { view: 'person', name: hsh.slice(8) };
  if (hsh.startsWith('/tag/')) return { view: 'tag', name: hsh.slice(5).toLowerCase() };
  if (hsh === '/library') return { view: 'library' };
  return { view: 'today' };
}

// ---------- render loop ----------
let stale = false, query = '', searchOpen = false, searchTimer = 0;
function editingInMain() {
  const a = document.activeElement;
  return a && $('#main')?.contains(a) && (a.isContentEditable || /INPUT|TEXTAREA|SELECT/.test(a.tagName));
}
let leaving = 0;  // rows falling away after a tick: the page is not redrawn under them (see fallAway)
const memo = new Map();  // results that scan every file; cleared whenever files change (render)
const memoized = (key, fn) => (memo.has(key) ? memo.get(key) : (memo.set(key, fn()), memo.get(key)));
function render() {
  tagCache = null; memo.clear();
  renderTabbar();
  // no tucking the sidebar away any more (Levin, 8 Nov 2026): its width is dragged at its edge instead, and kept
  if (ui.sideCollapsed) { ui.sideCollapsed = false; saveUi(); }
  document.body.classList.toggle('side-collapsed', false);
  if (ui.sideWidth) document.documentElement.style.setProperty('--side', `${ui.sideWidth}px`);
  if (!$('.drawer-back')) document.body.append(h('div', { class: 'drawer-back', onclick: closeDrawer }));
  renderSide();
  // quick-entry fields (data-keep) survive a redraw; other edits defer it until blur
  const a = document.activeElement;
  const keep = a?.dataset?.keep && $('#main').contains(a) ? { key: a.dataset.keep, value: a.value, pos: a.selectionStart } : null;
  if ((!keep && editingInMain()) || drag || leaving || (drawOpen && $('.journal-box .pad-canvas'))) { stale = true; return; }  // (nor while he draws in the journal)
  stale = false;
  renderMain();
  if (keep) {
    const el = $(`#main [data-keep="${keep.key}"]`);
    if (el) { el.value = keep.value; el.focus(); try { el.setSelectionRange(keep.pos, keep.pos); } catch {} }
  }
}
document.addEventListener('focusout', () => setTimeout(() => { if (stale && !editingInMain() && !leaving) { stale = false; renderMain(); } }, 0));
let raf = 0;
let filesChanged = false;
// sync status changes (no paths) only touch the sidebar, so taps on the page aren't lost mid-redraw
// a finger is on the card being sorted, or it glides on after a flick: a sync waits with its redraw, 10 s at most. A touch anywhere else ends
// the waiting: Done, tapped while the card still glides, must bring the next one at once
let onCard = null, cardAt = 0, glides = false, waits = 0;
addEventListener('scroll', (e) => { if (glides && e.target.classList?.contains('sort-card')) cardAt = Date.now(); }, { capture: true, passive: true });
document.addEventListener('touchstart', (e) => { onCard = e.target.closest?.('.sort-card') || null; glides = !!onCard; if (!glides) cardAt = 0; }, { capture: true, passive: true });
for (const t of ['touchend', 'touchcancel']) document.addEventListener(t, (e) => { if (!e.touches.length) onCard = null; }, { capture: true, passive: true });
const scheduleRender = (paths) => {
  if (paths || route().view === 'settings') filesChanged = true;
  // a timer, not requestAnimationFrame: that pauses in background windows and hidden panes
  clearTimeout(raf);
  waits ||= Date.now(); raf = setTimeout(function go() { if ((onCard?.isConnected || Date.now() - cardAt < 150) && Date.now() - waits < 10000) { raf = setTimeout(go, 100); return; } waits = 0; if (filesChanged) { filesChanged = false; render(); } else renderSide(); }, 16);
};
addEventListener('keydown', (e) => {
  if (e.key === '/' && !e.metaKey && !e.ctrlKey && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName) && !document.activeElement?.isContentEditable) {
    e.preventDefault();
    if (isMobile()) openDrawer();
    openSearch();
  }
});
const writeFromLink = () => { if (!route().write || !vault.backend) return; history.replaceState(history.state, '', '#/'); renderMain(); openQuickAdd(); };
const scrolls = new Map();  // page → how far down it was, for coming back
// depth: how many pages this visit has gone on from the page the app opened on (the back button shows while it is > 0)
let goingBack = false, navN = 0, depth = history.state?.d ?? 0;
// far: the depth of the last page there is to go forward to (after Back it lies ahead); a reload keeps the browser's pages
let far = Math.max(depth, +(sessionStorage.getItem('mf-far') || 0));
// a page reached by Back already carries a number in its history entry; a new one gets one now, and its depth
addEventListener('hashchange', (e) => {
  scrolls.set(new URL(e.oldURL).hash, scrollY);
  goingBack = history.state?.n != null;
  if (goingBack) depth = history.state.d ?? 0;
  else { if (location.hash.startsWith('#/sort/')) sortAt = null; history.replaceState({ n: ++navN, d: ++depth }, ''); far = depth; sessionStorage.setItem('mf-far', far); }
});
addEventListener('hashchange', () => { stale = false; doneOpen.clear(); weekSel = null; shownFull.clear(); writtenOut.clear(); closeDrawer(); if (route().write) return writeFromLink(); if (route().drawer) openDrawer(); followTab(); renderSide(); renderTabbar(); renderMain(); $('#main').scrollTop = 0; const back = goingBack; goingBack = false; scrollTo(0, back ? scrolls.get(location.hash) || 0 : 0); $('#main > .page')?.classList.add(pageDir > 0 ? 'enter-right' : pageDir < 0 ? 'enter-left' : 'enter'); pageDir = 0; if (!back) $('#cal-now, #week-now')?.scrollIntoView({ block: 'start' }); if (pendingFind) setTimeout(jumpToFound, 60); });

// Stella's self-check (System/Health.md) shows only when you tap Stella (Levin, 8 Nov 2026: no red banner). Nothing in
// the Lab waits on Levin any more (29 Nov 2026): questions and reminders reach him in a Claude chat
const openTexts = (p) => (vault.exists(p) ? md.parseList(vault.read(p)).filter((x) => x.kind === 'item' && x.checkbox && !x.checked).map((x) => x.text) : []);
const health = () => { const t = vault.read(HEALTH); return t ? { line: t.slice(md.splitFrontmatter(t).bodyStart).trim().split('\n')[0], updated: md.splitFrontmatter(t).data.updated } : null; };
// cards Stella filed (System/Filed.md, from the filing tool and skill): red in their list until Levin has looked
// (Levin, 8 Nov 2026: red only for what Stella adds or files, never for what he adds himself)
const FILED = 'System/Filed.md';
const filedEntries = () => memoized('filed', () => (vault.read(FILED) || '').split('\n').filter((l) => l.startsWith('- '))
  .map((l) => { const [at, path, ...rest] = l.slice(2).split(' | '); const text = rest.join(' | ').trim(); return { at, path: (path || '').trim(), text, key: `${(path || '').trim()}|${text}` }; }));
function filedFresh(path) {
  if (!ui.seenFiled) { ui.seenFiled = filedEntries().map((e) => e.key); saveUi(); }  // the first time: what is there counts as seen
  const body = vault.read(path) || '';
  return filedEntries().filter((e) => e.path === path && !ui.seenFiled.includes(e.key) && body.includes(e.text));
}
const freshText = (path, text) => filedFresh(path).some((e) => e.text === text || e.text.endsWith(text));

// ---------- areas ----------
// a file belongs to the Planner when its frontmatter says `area: planner`
// three areas: Planner (frontmatter `area: planner`), Lists (the other lists) and Collections (notes, trackers)
// `area: lab` (the Museum's lists, which its site reads) shows under the Lab instead of in Lists
const area = (path) => { const a = md.splitFrontmatter(vault.read(path) || '').data.area; return a === 'planner' ? 'planner' : a === 'lab' ? 'lab' : a === 'hidden' ? 'hidden' : section(path) === 'Lists' ? 'lists' : 'collections'; };
function followTab() {
  if (isMobile()) return;  // the phone: ≡ opens on the tab last picked in it, whatever page is open (Levin, 10 Nov 2026)
  const r = route();
  if (r.view === 'file' && vault.exists(r.path)) { const a = area(r.path); ui.tab = a === 'lab' || a === 'hidden' || ['System'].includes(section(r.path)) || r.path === PEOPLE || a !== 'collections' ? 'planner' : a; }
  else if (['today', 'lab', 'heartbeat', 'calendar', 'day', 'recent', 'tag', 'library', 'settings', 'people', 'person'].includes(r.view)) ui.tab = 'planner';
  else if (['person', 'people'].includes(r.view)) ui.tab = 'planner';
  saveUi();
}
async function setArea(path, to) {
  const text = vault.read(path) || '';
  await vault.write(path, md.setFrontmatterKey(text, 'area', to === 'planner' ? 'planner' : null));
  ui.tab = area(path) === 'collections' ? 'collections' : 'planner'; saveUi(); renderSide(); renderMain();
}

// ---------- sidebar ----------
function sortKey(path) {
  const o = Number(md.splitFrontmatter(vault.read(path) || '').data.order);
  return [Number.isFinite(o) ? o : 1e9, title(path).toLowerCase()];
}
const byOrder = (a, b) => { const [x, y] = [sortKey(a), sortKey(b)]; return x[0] - y[0] || x[1].localeCompare(y[1], undefined, { numeric: true }); };

function tree() {
  const root = { dirs: {}, files: [] };
  for (const f of vault.list()) {
    if (!/\.md$/i.test(f.path) || f.path === INBOX) continue;
    const parts = f.path.split('/');
    if (HIDDEN.includes(parts[0])) continue;
    let node = root;
    for (const p of parts.slice(0, -1)) node = node.dirs[p] ||= { dirs: {}, files: [] };
    node.files.push(f.path);
  }
  return root;
}

const freshCount = (path) => filedFresh(path).length;
// what is new in a tab of ≡ (on the phone without the pages that have their own place in the bar)
const inBar = (path) => isMobile() && barKeys().includes(barKey(path));
const freshIn = (tab) => vault.list().map((f) => f.path).filter((p) => /\.md$/i.test(p) && !['System', 'Backups'].includes(section(p)) && p !== INBOX
  && (area(p) === 'collections' ? 'collections' : 'planner') === tab && !inBar(p)).reduce((n, p) => n + freshCount(p), 0);
function badge(path) {
  const n = freshCount(path);
  if (n) return h('i', { class: 'nav-new', 'aria-label': `${n} new` }, String(n));
  const t = vault.read(path) || '';
  const type = md.fileType(path, t);
  if (type === 'list') { const n = md.countOpen(t); return n || ''; }
  return '';
}

// ---------- touch: swipe from the left edge to go back; swipe rows for quick actions ----------
// a row follows the finger; past 80px the action runs: `left` for a swipe to the left, `right` for one to the right
// `hold`: pressing a row for half a second (e.g. to start selecting).
// `lift`: pressing it lifts it instead, to drag it somewhere else ({ start, move, end }); let go without moving = `hold`
// A text being edited keeps the phone's own touches (Levin, 11 Dec 2026: "when I try to double click and drag to select
// the text, it does not allow me to higlight the text but moves the note / gets stuck on a move command"): a touch in
// the text that has the cursor, a second tap right after a first one (a double tap), or a touch while text in the row
// is selected never lifts the row; it selects, moves the cursor or opens the phone's menu. Checked again when the hold
// runs out, since the first tap's focus can come after the second touch. (Task texts are contenteditable
// "plaintext-only", so a check for [contenteditable="true"] would miss them.)
function editingAt(el, target) {
  const ae = document.activeElement;
  if (ae && ae !== document.body && (ae.isContentEditable || ae.matches?.('input, textarea, select')) && ae.contains(target)) return true;
  const s = document.getSelection();
  return !!s && !s.isCollapsed && !!s.anchorNode && el.contains(s.anchorNode);
}
function swipe(el, { left = null, right = null, hold = null, lift = null } = {}) {
  if (!left && !right && !hold && !lift) return el;
  el.classList.add('swipe-row');
  let x0 = 0, y0 = 0, dx = 0, on = false, decided = false, timer = null, lifted = false, target = null, upAt = 0, ux = 0, uy = 0;
  const noClick = () => { const no = (e) => { e.preventDefault(); e.stopPropagation(); }; el.addEventListener('click', no, { capture: true, once: true }); el.addEventListener('touchstart', () => el.removeEventListener('click', no, true), { capture: true, once: true, passive: true }); };
  el.addEventListener('touchstart', (e) => {
    if (lifted && e.touches.length > 1) return;  // a second finger while it is lifted: the lift goes on (else it stuck)
    if (on && dx) { on = false; el.classList.remove('swiping', 'swipe-ready'); el.style.transform = ''; }  // (a second finger: the row goes back to its place)
    const t = e.touches[0];
    if (t.clientX < 44) return;  // the left edge opens the sidebar
    if (e.target.closest?.('.swipe-row') !== el) return;  // a sub-task's own row takes its touches (2 Dec 2026)
    clearTimeout(timer);
    target = e.target;
    const second = Date.now() - upAt < 450 && Math.abs(t.clientX - ux) < 30 && Math.abs(t.clientY - uy) < 30;
    on = false; decided = false; lifted = false; dx = 0;
    if (e.touches.length > 1 || editingAt(el, target) || (second && target.closest?.('[contenteditable]'))) return;  // (the text's own touch)
    x0 = t.clientX; y0 = t.clientY; on = true;
    if (lift) timer = setTimeout(() => { if (on && !decided) { on = false; if (editingAt(el, target)) return; lifted = true; navigator.vibrate?.(10); lift.start(x0, y0); } }, 350);
    else if (hold) timer = setTimeout(() => { if (on && !decided) { on = false; if (editingAt(el, target)) return; noClick(); navigator.vibrate?.(10); hold.run(); } }, 500);
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (lifted) { e.preventDefault(); lift.move(e.touches[0].clientX, e.touches[0].clientY); return; }  // dragging: the page doesn't scroll
    if (!on) return;
    const t = e.touches[0], mx = t.clientX - x0, my = t.clientY - y0;
    if (!decided) { if (Math.abs(mx) < 10 && Math.abs(my) < 10) return; decided = true; clearTimeout(timer); if (Math.abs(my) > Math.abs(mx)) { on = false; return; } }
    if ((mx < 0 && !left) || (mx > 0 && !right) || (!left && !right)) return;
    dx = mx;
    el.classList.add('swiping');
    el.style.transform = `translateX(${dx}px)`;
    el.dataset.swipe = (dx < 0 ? left : right)?.label || '';
    el.classList.toggle('swipe-left', dx < 0);
    el.classList.toggle('swipe-ready', Math.abs(dx) > 80);
  }, { passive: false });
  el.addEventListener('touchcancel', () => {
    clearTimeout(timer); on = false; el.classList.remove('swiping', 'swipe-ready'); el.style.transform = '';
    if (lifted) { lifted = false; lift.end(true); }
  });
  el.addEventListener('touchend', (e) => {
    clearTimeout(timer);
    const t = e.changedTouches?.[0]; if (t) { upAt = Date.now(); ux = t.clientX; uy = t.clientY; }
    if (lifted) { lifted = false; noClick(); if (!lift.end()) hold?.run(); return; }
    if (!on) return;
    on = false;
    const act = dx < -80 ? left : dx > 80 ? right : null;
    el.classList.remove('swiping', 'swipe-ready');
    el.style.transform = '';
    if (Math.abs(dx) > 10) noClick();
    if (act) act.run();
  });
  return el;
}

// ---------- dragging tasks, as in Google Tasks: up and down to reorder, sideways to make it a sub-task (or not) ----------
const STEP = 28;  // one level of indent, in pixels (as the list draws sub-tasks)
let drag = null;
function liftRow(path, it, itemEl, x, y) {
  const list = itemEl.closest('.list'), row = itemEl.querySelector('.item-row');
  // the places it can go: between the other open rows (not inside itself)
  const rows = [...list.querySelectorAll('.item[data-depth]')].filter((r) => r !== itemEl && !itemEl.contains(r) && !r.closest('.completed'));
  const b = row.getBoundingClientRect();
  const ghost = row.cloneNode(true);
  ghost.classList.add('drag-ghost');
  Object.assign(ghost.style, { left: b.left + 'px', top: b.top + 'px', width: b.width + 'px' });
  const line = h('div', { class: 'drop-line' });
  document.body.append(ghost, line);
  document.body.classList.add('dragging');
  const live = followTask(path, it);  // (before the text being typed is left: it may be this very task's)
  document.activeElement?.blur?.();
  itemEl.classList.add('drag-src');
  const depth0 = +itemEl.dataset.depth;
  drag = { path, it, live, itemEl, rows, ghost, line, x0: x, y0: y, depth0, base: b.left - depth0 * STEP, right: b.right, slot: null, moved: false };
  moveDrag(x, y);
}
function moveDrag(x, y) {
  if (drag && overSide(drag, x, y)) return;
  if (drag?.task) return moveTask(x, y);
  const d = drag; if (!d) return;
  if (Math.abs(y - d.y0) > 6 || Math.abs(x - d.x0) > 12) d.moved = true;
  d.ghost.style.transform = `translate(${x - d.x0}px, ${y - d.y0}px)`;
  const box = (r) => r.querySelector('.item-row').getBoundingClientRect();
  // over the middle of another task: it becomes that task's sub-task (the row lights up; no line)
  const onto = ontoIntent(d, ontoRow(d.rows, y, box), x, y, moveDrag);
  markOnto(onto);
  d.ghost.classList.toggle('as-sub', !!onto);
  if (onto) { d.slot = { onto }; d.line.style.display = 'none'; d.ghost.style.transform = `translate(${x - d.x0 + STEP}px, ${y - d.y0 + 26}px)`; edgeScroll(x, y); return; }
  d.line.style.display = '';
  let i = d.rows.findIndex((r) => { const b = box(r); return b.top + b.height / 2 > y; });
  if (i < 0) i = d.rows.length;
  const above = d.rows[i - 1], below = d.rows[i], dep = (r) => +r.dataset.depth;
  const max = above ? dep(above) + 1 : 0, min = below ? dep(below) : 0;
  const depth = Math.max(min, Math.min(max, d.depth0 + Math.round((x - d.x0) / STEP)));
  d.slot = { above, below, depth };
  const top = below ? box(below).top : above ? box(above).bottom : box(d.itemEl).top;
  Object.assign(d.line.style, { top: top - 1 + 'px', left: d.base + depth * STEP + 'px', width: Math.max(40, d.right - d.base - depth * STEP) + 'px' });
  edgeScroll(x, y);
}
// near the top or bottom of the screen the page scrolls along, also while the finger rests there (to reach another day)
let edgeTimer = null, edgeXY = null;
const edgeStep = (y) => (y < 90 ? -8 : y > innerHeight - 150 ? 8 : 0);
function edgeScroll(x, y) {
  edgeXY = [x, y];
  // (a task picked up there: only once the hand has gone 8px towards that edge or has been away from it; before, the page ran off under a hand that held still)
  const n = edgeStep(y);
  if (!n || (y - drag.y0) * Math.sign(n) >= 8) drag.edgeOn = true;
  if (!n || !drag.edgeOn) return stopEdge();
  edgeTimer ||= setInterval(() => {
    const [ex, ey] = edgeXY, n = edgeStep(ey);
    if (!drag || !n) return stopEdge();
    scrollBy(0, n); const m = $('#main'); if (m) m.scrollTop += n;
    moveDrag(ex, ey);
  }, 16);
}
function stopEdge() { clearInterval(edgeTimer); edgeTimer = null; }
function endDrag(cancel = false) {
  sideAgain();  // (the list under the pointer as it stands now)
  if (drag?.side) {  // let go over the sidebar: filed in the list that is marked there, else all stays as it was
    const d = drag, to = !cancel && d.side.to; offSide(d); endDrag(true);
    if (to) openMoveSheet(d.path, d.live.get() || d.it, null, to);
    return true;
  }
  if (drag?.task) return endTask(cancel);
  const d = drag; drag = null; stopEdge();
  if (!d) return false;
  d.ghost.remove(); d.line.remove(); d.itemEl.classList.remove('drag-src'); document.body.classList.remove('dragging'); markOnto(null); clearTimeout(d.candTimer);
  if (cancel || !d.moved || !d.slot) { if (stale && !leaving) { stale = false; renderMain(); } return false; }
  if (d.slot.onto) { const p = d.slot.onto._it; withUndo('Made a sub-task', [d.path], () => nestUnder(d.path, d.it, p)); return true; }
  const { above, below, depth } = d.slot;
  // exactly where the line showed it: right before the row below when it sits at that depth, else at the end of the row above
  const to = below && +below.dataset.depth === depth ? { before: below._it, depth }
    : above ? { after: above._it, depth } : { before: below?._it || null, depth };
  withUndo('Moved', [d.path], () => update(d.path, (t) => md.dropItem(t, d.it, to)));
  return true;
}
// ---------- a task let go on a list in the sidebar is filed there, as by File into (Mac) ----------
// Over the sidebar the row in the air is a small label beside the pointer, and the page's own marks and scrolling wait. The
// list under the pointer turns black if it takes the task; the list one is in, the Lab, folders, headings and buttons never do.
// Resting on a closed folder or on the other tab opens it, and resting near its top or bottom edge scrolls a long sidebar
const SIDE_IN = 16;  // (the handles lie close to the sidebar: a row dragged up or down the page may stray this far into it)
function overSide(d, x, y) {
  const edge = isMobile() ? 0 : $('#side').getBoundingClientRect().right;
  if (!edge || x >= edge - (d.side ? 0 : SIDE_IN)) { if (d.side) offSide(d); return false; }
  edgeScroll(x, y); stopEdge();  // (the page waits, but keeps count of where the hand has been: back near its edge it scrolls again)
  if (!d.side) {
    clearTimeout(d.candTimer); d.cand = null; markOnto(null); document.querySelectorAll('.ws-day.drop').forEach((el) => el.classList.remove('drop'));
    d.line.style.display = d.ghost.style.display = 'none';
    d.side = { label: h('div', { class: 'drag-label' }, $('.item-text', d.ghost)?.textContent.trim() || 'Task') };
    document.body.append(d.side.label); $('#side').classList.add('filing');
  }
  const s = d.side, at = () => document.elementFromPoint(...s.at)?.closest('#side a, #side button'); s.at = [x, y];
  s.takes ||= sideTakes(d.path, d.it);
  const el = at(), to = el?.dataset.path, row = to && s.takes.has(to) ? el : null;
  s.to = row && to;
  document.querySelectorAll('#side .drop-file').forEach((r) => r !== row && r.classList.remove('drop-file')); row?.classList.add('drop-file');
  // (known by its name: a sync may draw the sidebar anew meanwhile)
  const shut = (b) => (b?.matches('.folder-head:not(.open), .tab:not(.active)') ? ($('.nav-name', b) || b).textContent : null), rest = shut(el);
  if (rest !== s.rest) { clearTimeout(s.timer); s.rest = rest; if (rest) s.timer = setTimeout(() => { const b = at(); if (drag === d && d.side === s && shut(b) === rest) b.click(); }, 600); }
  // (not at once: a list near the edge ran off from under the hand that aimed at it. A folder there has opened by then)
  const nb = $('#side .nav').getBoundingClientRect(), step = y < nb.top + 28 ? -4 : y > nb.bottom - 28 ? 4 : 0, t0 = performance.now();
  if (step !== s.step) { clearInterval(s.roll); s.roll = 0; s.step = step; }
  if (step) s.roll ||= setInterval(() => {
    if (performance.now() - t0 < 700) return;
    const n = $('#side .nav'), was = n.scrollTop; n.scrollTop += step;
    if (n.scrollTop !== was) overSide(d, ...s.at); else { clearInterval(s.roll); s.roll = 0; }
  }, 16);
  // the label: right below the pointer, and never on the row that is marked; above it at the foot of the window
  const w = s.label.offsetWidth, ht = s.label.offsetHeight, b = row?.getBoundingClientRect(), low = Math.max(y + 18, b ? b.bottom + 3 : 0);
  Object.assign(s.label.style, { left: Math.max(4, Math.min(x + 12, innerWidth - w - 8)) + 'px', top: (low + ht < innerHeight - 4 ? low : Math.min(y - 8, b ? b.top - 3 : y) - ht) + 'px' });
  return true;
}
function offSide(d) {
  const s = d.side; d.side = null; clearTimeout(s.timer); clearInterval(s.roll);
  s.label.remove(); $('#side').classList.remove('filing'); d.ghost.style.display = ''; document.querySelectorAll('#side .drop-file').forEach((r) => r.classList.remove('drop-file'));
}
// the sidebar was drawn anew, or the task is let go: what lies under the pointer now
function sideAgain() { if (drag?.side) { drag.side.takes = null; overSide(drag, ...drag.side.at); } }
// (the wheel moves the list under a pointer that holds still)
addEventListener('scroll', (e) => { if (drag?.side && e.target.closest?.('#side')) overSide(drag, ...drag.side.at); }, { capture: true, passive: true });
// the rows of the sidebar that take it: what File into offers (Today by its name), not where it stands already. (On Today the week's
// tasks stand too: there Week takes them and asks for the day)
function sideTakes(from, it) {
  if (from === DAILIES) return new Set();  // (a daily has no File into: it stays among the dailies)
  const { recent, lists, notes } = filePlaces(from);
  return new Set([...quickPlaces(from).map((q) => (q.due ? 'today' : q.path)), ...recent, ...lists.map(({ p }) => p), ...notes].filter((p) => (p !== from || (p === THISWEEK && route().view === 'day')) && !(p === 'today' && it.due === iso(new Date()))));
}
// a lifted row never stays stuck in the air (Levin, 11 Dec 2026: "gets stuck on a move command"): if the phone took the
// touch over and its end never reached the row, the next touch (with no finger still holding the row), leaving the app or
// the window losing focus puts it back where it was
document.addEventListener('touchstart', (e) => { if (drag && e.touches.length === 1) endDrag(true); }, { capture: true, passive: true });
addEventListener('pagehide', () => { if (drag) endDrag(true); });
addEventListener('blur', () => { if (drag) endDrag(true); });
document.addEventListener('visibilitychange', () => { if (document.hidden && drag) endDrag(true); });
// ---------- sub-tasks: made and undone by dragging onto a task, or by the menu and the task's sheet ----------
// (Levin, 2 Dec 2026: "I need a better ability to move tasks ... trying to move this task as being a subtask of the leader
// task, and it simply doesn't let me ... make the whole moving task stuff much smoother")
// the item `it` sits under (null at the top level), and the one just above it on its own level (null if it is first)
// (sub-items carry no kind and count their indent in columns, a tab being 4: `level` counts the steps instead)
const isTask = (n) => n && n.kind !== 'md' && typeof n.text === 'string' && 'checkbox' in n;
function treeOf(text, it) {
  const all = [];
  const walk = (nodes, parent, level) => {
    const items = nodes.filter(isTask);
    // `prev`: the nearest open task above on the same level (a ticked one waits out of sight under Completed)
    items.forEach((n, i) => { all.push({ node: n, parent, prev: items.slice(0, i).reverse().find((x) => !x.checked) || null, level }); walk(n.children || [], n, level + 1); });
  };
  walk(md.parseList(text), null, 0);
  const g = md.findItem(text, it);
  return (g && all.find((x) => x.node.line === g.line)) || null;
}
// `it` becomes the last sub-task of `parent`, in the same file; a date it shares with its parent goes, since it now
// shows under it (a sub-task with its own date would show twice on that day), unless it has a time or a repeat
function nestUnder(path, it, parent) {
  update(path, (t) => {
    const p = treeOf(t, parent); if (!p || (p.node.line === it.line && p.node.text === it.text)) return t;
    const depth = p.level + 1;
    let u = md.dropItem(t, it, { after: p.node, depth });
    // (a time or a repeat needs its date: then it stays)
    if (it.due && it.due === p.node.due && !it.time && !it.repeat) { const g = md.findItem(u, { line: -1, text: it.text, indent: depth * 4 }); if (g) u = md.setItemDue(u, g.line, null); }
    return u;
  });
}
// a sub-task steps out of its task: it goes right after its old parent, on the parent's level (with its own sub-tasks)
function unnest(path, it) {
  update(path, (t) => { const f = treeOf(t, it); return f?.parent ? md.dropItem(t, f.node, { after: f.parent, depth: f.level - 1 }) : t; });
}
// the menu entry for the way out (the way in is dragging; 'Add sub-task' makes a new one: taskMenu)
function nestActions(path, it) {
  const f = treeOf(vault.read(path) || '', it); if (!f) return [];
  const short = (text) => { const s = h('span', { html: renderInline(vault, text) }).textContent.trim() || text, c = [...s]; return c.length > 24 ? c.slice(0, 22).join('').trim() + '…' : s; };  // (as its row shows it)
  return [
    f.parent && [`Out of “${short(f.parent.text)}”`, () => withUndo('Moved out', [path], () => unnest(path, f.node))],
  ].filter(Boolean);
}
// while dragging: the row under the finger, if the finger is over its middle (the top and bottom thirds go between rows)
function ontoRow(rows, y, boxOf, ok = () => true) {
  for (const r of rows) {
    const b = boxOf(r);
    if (y >= b.top + b.height * 0.3 && y <= b.bottom - b.height * 0.3) return ok(r) ? r : null;
  }
  return null;
}
// only after the finger has rested on that task for a moment: a quick drag past it only reorders
const ONTO_MS = 320;
function ontoIntent(d, cand, x, y, again) {
  d.lx = x; d.ly = y;
  if (cand !== d.cand) {
    d.cand = cand; d.candAt = performance.now(); clearTimeout(d.candTimer);
    if (cand) d.candTimer = setTimeout(() => { if (drag === d) again(d.lx, d.ly); }, ONTO_MS + 20);
  }
  return cand && performance.now() - d.candAt >= ONTO_MS ? cand : null;
}
const markOnto = (r) => { document.querySelectorAll('.drop-onto').forEach((x) => x !== r && x.classList.remove('drop-onto')); r?.classList.add('drop-onto'); };

// This week (Levin, 8 Nov 2026): a task held (phone) or by its grip (Mac) can go anywhere among the coming days:
// dropped on another day it gets that day; its place among that day's tasks is kept in This week's order
function liftTask(it, rowEl, x, y) {
  const b = rowEl.getBoundingClientRect(), ghost = rowEl.cloneNode(true);
  ghost.classList.add('drag-ghost');
  Object.assign(ghost.style, { left: b.left + 'px', top: b.top + 'px', width: b.width + 'px' });
  const line = h('div', { class: 'drop-line' });
  document.body.append(ghost, line);
  document.body.classList.add('dragging');
  const live = followTask(it.path, it);  // (as above)
  document.activeElement?.blur?.();
  rowEl.classList.add('drag-src');
  drag = { task: true, path: it.path, it, live, rowEl, ghost, line, x0: x, y0: y, slot: null, moved: false };
  moveTask(x, y);
}
function moveTask(x, y) {
  const d = drag;
  if (Math.abs(y - d.y0) > 6) d.moved = true;
  d.ghost.style.transform = `translate(0, ${y - d.y0}px)`;
  const letter = document.elementsFromPoint(x, y).map((el) => el.closest?.('[data-drop-day]')).find(Boolean);
  document.querySelectorAll('.ws-day.drop').forEach((el) => el !== letter && el.classList.remove('drop'));
  if (letter) { stopEdge(); letter.classList.add('drop'); d.line.style.display = 'none'; d.slot = { day: letter.dataset.dropDay, before: null, after: null }; return; }
  d.line.style.display = '';
  edgeScroll(x, y);
  const secs = [...document.querySelectorAll('section[data-day]')];
  const sec = secs.filter((s) => s.getBoundingClientRect().top <= y).at(-1) || secs[0];
  if (!sec) return;
  const rows = [...sec.querySelectorAll('.task-row')].filter((r) => r !== d.rowEl && !d.rowEl.contains(r));
  // over the middle of another task of the same list: it becomes that task's sub-task (Levin, 2 Dec 2026)
  const onto = ontoIntent(d, ontoRow(rows, y, (r) => r.getBoundingClientRect(), (r) => r._it && r._it.path === d.it.path && r._it.text !== d.it.text), x, y, moveTask);
  markOnto(onto);
  d.ghost.classList.toggle('as-sub', !!onto);
  if (onto) { d.line.style.display = 'none'; d.slot = { onto: onto._it }; d.ghost.style.transform = `translate(${STEP}px, ${y - d.y0 + 26}px)`; return; }
  const below = rows.find((r) => { const b = r.getBoundingClientRect(); return b.top + b.height / 2 > y; });
  const above = below ? rows[rows.indexOf(below) - 1] : rows.at(-1);
  const ref = (below || above || [...sec.querySelectorAll('.day-head, .event')].at(-1) || sec).getBoundingClientRect(), sb = sec.getBoundingClientRect();
  Object.assign(d.line.style, { top: (below ? ref.top : ref.bottom) - 1 + 'px', left: sb.left + 12 + 'px', width: sb.width - 24 + 'px' });
  d.slot = { day: sec.dataset.day, before: below?._it || null, after: !below && above ? above._it : null };
}
function endTask(cancel) {
  const d = drag; drag = null; stopEdge();
  d.ghost.remove(); d.line.remove(); d.rowEl.classList.remove('drag-src'); document.body.classList.remove('dragging');
  document.querySelectorAll('.ws-day.drop').forEach((el) => el.classList.remove('drop')); markOnto(null); clearTimeout(d.candTimer);
  if (cancel || !d.moved || !d.slot) { if (stale && !leaving) { stale = false; renderMain(); } return false; }
  if (d.slot.onto) { const p = d.slot.onto; withUndo('Made a sub-task', [d.it.path], () => nestUnder(d.it.path, d.it, p)); return true; }
  const { day, before, after } = d.slot, it = d.it;
  if (it.indent) {
    // a sub-task dropped between tasks: a task of its own on that day; next to the task it was dropped by when that task is
    // in its list, else right after the top task it came from
    withUndo('Moved', [...new Set([it.path, THISWEEK])], () => {
      const near = before?.path === it.path ? { before, depth: 0 } : after?.path === it.path ? { after, depth: 0 } : null;
      update(it.path, (t) => {
        let f = treeOf(t, it); if (!f) return t;
        let top = f; while (top.parent) top = treeOf(t, top.parent) || { parent: null, node: top.parent };
        return md.dropItem(t, f.node, near || { after: top.node, depth: 0 });
      });
      const flat = { ...it, line: -1, indent: 0 };
      if (it.path === TASKS) setDay(it.path, flat, day);  // (the undated backlog: with a day it moves into This week)
      else update(it.path, (t) => { const g = md.findItem(t, flat); return g ? md.setItemDue(t, g.line, day) : t; });
    });
    return true;
  }
  withUndo(it.due !== day ? `Moved to ${dayLabel(day).toLowerCase()}` : 'Moved', [...new Set([it.path, THISWEEK])], () => {
    if (it.due !== day) setDay(it.path, it, day);  // (from General To-Do it moves into This week, as any task given a day)
    const nb = before?.path === THISWEEK && before, na = after?.path === THISWEEK && after;
    if ((nb || na) && !it.indent) update(THISWEEK, (t) => md.dropItem(t, it.path === THISWEEK ? it : { ...it, src: null, line: -1 }, nb ? { before: nb, depth: 0 } : { after: na, depth: 0 }));
  });
  return true;
}
// on the Mac: a grip beside each task (shown on hover) drags it with the mouse
function dragGrip(start) {
  return h('span', { class: 'grip', 'aria-hidden': 'true', title: 'Drag to move; rest on another task to make it its sub-task, or let go on a list in the sidebar to file it there', onmousedown: (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    start(e.clientX, e.clientY);
    const mv = (ev) => moveDrag(ev.clientX, ev.clientY);
    const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); endDrag(); };
    addEventListener('mousemove', mv); addEventListener('mouseup', up);
  } });
}

// a list item moved to another list or note, with its sub-items and notes
function moveTo(from, it, target) {
  const src = vault.read(from) || '';
  const f = md.findItem(src, it); if (!f || !target || target === from) return;
  // into Shopping a lone item joins To buy (and the usual items); one with sub-items or notes goes whole, under To buy:
  // only its text went before, and its sub-tasks were lost (Levin, 17 Nov 2026: "make sure subtasks never get lost")
  if (target === SHOP && f.end - f.line > 1) {
    let block = md.extractBlock(src, f);
    block = [md.setItemFields(block[0], 0, { due: null, time: null, repeat: null }), ...block.slice(1)];
    update(SHOP, (t) => { const L = t.split('\n'), at = L.findIndex((l) => /^#{1,6}\s+to buy\s*$/i.test(l));
      if (at < 0) return md.insertBlock(t, block, { top: true });
      let k = at + 1; while (k < L.length && !L[k].trim()) k++; L.splice(k, 0, ...block); return L.join('\n'); });
    update(from, (t) => { const g = md.findItem(t, it); return g ? md.deleteItem(t, g) : t; }); noteRecent(target); return;
  }
  if (target === JOURNAL) { addToJournal([f.text, ...md.extractBlock(src, f).slice(1).map((l) => l.replace(/^\s*(?:- (?:\[.\] )?)?/, ''))].join('\n')); update(from, (t) => { const g = md.findItem(t, it); return g ? md.deleteItem(t, g) : t; }); noteRecent(target); return; }
  if (target === SHOP) { update(SHOP, (t) => shopAdd(t, f.text)); update(from, (t) => { const g = md.findItem(t, it); return g ? md.deleteItem(t, g) : t; }); noteRecent(target); return; }
  let block = md.extractBlock(src, f);
  // filed anywhere, an item goes without its day, time or repeat: otherwise it stayed on Today, filed but still due
  // (Levin, 16 Nov 2026 for collections; 17 Nov 2026 for every list). A move to a day goes through moveToWeek instead
  if (f.due || f.repeat) block = [md.setItemFields(block[0], 0, { due: null, time: null, repeat: null }), ...block.slice(1)];
  const isList = md.fileType(target, vault.read(target) || '') === 'list';
  // into a note in Collections that is not a list, as the flame writes there: at its end, as a list item if the note ends
  // with a list (with that list's marker), else as a paragraph, the sub-items as plain lines under it; never a stray tick
  // box in a text (Levin, 17 Dec 2026: filing by hand into any list or collection has to be robust)
  if (section(target) === 'Notes' && !isList) {
    const text = block[0].replace(/^\s*(?:[-*] (?:\[.\] )?)?/, ''), plain = (l) => l.replace(/^(\s*)- \[.\] /, '$1- ');
    update(target, (t) => {
      const body = t.replace(/\s*$/, ''), last = body.split('\n').at(-1) || '', li = last.match(/^(- \[[ xX]\] |- |\* )/);
      if (li) { const box = /\[/.test(li[1]); return `${body}\n${li[1].replace(/\[[xX]\]/, '[ ]')}${text}${block.slice(1).map((l) => '\n' + (box ? l : plain(l))).join('')}\n`; }
      const subs = block.slice(1).map((l) => plain(l).replace(/^\t/, ''));
      return `${body}${body.trim() ? '\n\n' : ''}${text}${subs.length ? '\n\n' + subs.join('\n') : ''}\n`;
    });
  } else update(target, (t) => md.insertBlock(t, block, { top: isList }));
  update(from, (t) => { const g = md.findItem(t, it); return g ? md.deleteItem(t, g) : t; });
  noteRecent(target);
}
// a sheet from the bottom: where should this go?
// File into (Levin, 10 Nov 2026): as the flame's sheet. The planner's chips first (Today, Week, General, Shopping, Smo;
// no Stella since 29 Nov 2026); Week opens its days in their place (tap Week again to go back); then every other list as small
// chips under its folder's name, in the sidebar's order, recent ones first, and the collections at the end
// again: a second tap at the same place, too soon to have read what came up there. bounce: the tap before, when the thumb bounced:
// a box that came to stand under that tap since then ignores this one (a neighbour's box, drawn anew or not, never lies there: its tick counts)
// spent: the tap that chose a place in File into. The sheet is gone at once, and the bar, Undo or a task's three dots lie there: its repeat meets nothing
let lastTap = [0, 0, 0], firstTap = lastTap, spent = null;
addEventListener('click', (e) => {
  const near = ([t, x, y], ms, px) => e.detail > 0 && isMobile() && e.timeStamp - t < ms && Math.hypot(e.clientX - x, e.clientY - y) < px;
  e.again = near(firstTap, 450, 30); e.bounce = near(lastTap, 250, 12) && lastTap;
  lastTap = [e.timeStamp, e.clientX, e.clientY, performance.now()]; if (!e.again) firstTap = lastTap;
  else if (spent === firstTap) { e.preventDefault(); e.stopPropagation(); }
}, true);
const quickPlaces = (from) => QUICK().filter((q) => !['here', 'picked'].includes(q.key) && (q.due || q.key === 'week' || q.path !== from));
function filePlaces(from) {
  const files = vault.list().map((f) => f.path).filter((p) => /\.md$/i.test(p) && ['Lists', 'Notes'].includes(section(p)) && p !== from);
  const recent = (ui.recent || []).filter((p) => files.includes(p));
  const lists = fileable().filter(({ p }) => p !== from);
  const fm = (p) => md.splitFrontmatter(vault.read(p) || '').data.folder || '';
  const notes = files.filter((p) => section(p) !== 'Lists' && area(p) === 'collections' && p !== JOURNAL).sort((a, b) => fm(a).localeCompare(fm(b)) || byOrder(a, b));
  return { recent, lists, fm, notes };
}
// `to`: a place chosen already (a task let go on it in the sidebar), a file or 'today'
function openMoveSheet(from, it, many = null, to = null) {
  const { recent, lists, fm, notes } = filePlaces(from);
  let week = to === THISWEEK;  // (Week asks for the day, as its chip does)
  const close = () => back.remove();
  // (looked up again when a place is chosen: it said "Filed in …" although the task had changed meanwhile and stayed where it was)
  const live = (many || [it]).map((x) => followTask(from, x));
  if (!live.some((l) => l.get())) return taskGone();
  const done = (msg, paths, fn) => {
    close(); if (!live.some((l) => l.get())) return taskGone();
    const all = live.map((l) => l.get()).filter(Boolean);
    withUndo(msg, paths, () => { for (const x of all) fn(many && !md.findItem(vault.read(from) || '', x) ? { ...x, src: null } : x); if (many) { ui.selected = {}; renderMain(); } });
  };
  // into a log (Event Log, Quotes, Polaroid Log) one card opens the log's own form, filled with the card: the number,
  // the day and the brackets are written as for any entry there (Levin, 17 Dec 2026: filing by hand loses nothing)
  const dots = (d) => (d ? d.split('-').reverse().join('.') : todayDots());
  const asEntry = (p, x) => {
    const f = live[0].get(), kind = LOGS[p]; if (!f) { close(); return taskGone(); }
    const text = (f?.text || x.text || '').replace(/^(?:this is (?:an? )?|add (?:this )?to (?:the )?)?(?:event log|event|ereignis|log|quote|zitat|polaroid)\s*[:,]?\s*/i, '').replace(/^./, (c) => c.toUpperCase());
    const subs = f ? md.extractBlock(vault.read(from) || '', f).slice(1).map((l) => l.replace(/^\s*(?:- (?:\[.\] )?)?/, '')).filter((l) => l.trim()) : [];
    const fields = kind === 'event' ? { day: dots(f?.due), text, lines: subs } : kind === 'quote' ? (() => { const m = text.match(/^([^:"“„]{1,40}):\s*(["“„«][\s\S]+)$/); return { author: m ? m[1].trim() : '', quote: [m ? m[2] : text, ...subs].join('\n') }; })() : { day: dots(f?.due), lines: [text, ...subs] };
    close();
    openLogEntry(p, kind, null, { fields, from, done: () => update(from, (t) => { const g = live[0].get(); return g ? md.deleteItem(t, g) : t; }) });
  };
  const file = (p) => (LOGS[p] && !many && vault.exists(p) ? asEntry(p, it) : done(`Filed in ${title(p)}`, [from, p], (x) => moveTo(from, x, p)));
  // a plan for several days ("Monday gym, Wednesday dentist"): one task a day in Week, each on the next such day
  const DAYW = ['sunday|sonntag', 'monday|montag', 'tuesday|dienstag', 'wednesday|mittwoch', 'thursday|donnerstag', 'friday|freitag', 'saturday|samstag'];
  const planOf = (x) => {
    const re = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|tomorrow|morgen|übermorgen)\b[\s:,–-]*/gi;
    const ms = [...(x.text || '').matchAll(re)], now = new Date();
    if (ms.length < 2) return null;
    const days = ms.map((m, i) => {
      const w = m[1].toLowerCase(), k = DAYW.findIndex((d) => d.split('|').includes(w));
      const n = k >= 0 ? ((k - now.getDay() + 7) % 7 || 7) : w === 'übermorgen' ? 2 : 1;
      const what = x.text.slice(m.index + m[0].length, i + 1 < ms.length ? ms[i + 1].index : undefined).replace(/📅\s*\d{4}-\d{2}-\d{2}/, '').replace(/[\s,;.]+(?:and|und)?\s*$/i, '').trim();
      return what && { due: iso(addDays(now, n)), what: what.replace(/^./, (c) => c.toUpperCase()) };
    }).filter(Boolean);
    days.lead = x.text.slice(0, ms[0].index).replace(/[\s:,;–-]+$/, '').trim().replace(/^(?:on|am|next|this)$/i, '');
    return days;
  };
  const plan = !many && planOf(it);
  const split = () => done('Split into days', [from, THISWEEK], (x) => {
    // (the card's details and sub-tasks go with the first day named, and so do words that stood before that day; before, they were lost)
    const src = vault.read(from) || '', g = md.findItem(src, x), under = g ? md.extractBlock(src, g).slice(1) : [];
    for (const t of [...plan].reverse()) update(THISWEEK, (w) => md.insertBlock(w, [`- [ ] ${t.what} 📅 ${t.due}`, ...(t === plan[0] ? [...(plan.lead ? ['\t' + plan.lead] : []), ...under] : [])], { top: true }));
    update(from, (t) => { const g = md.findItem(t, x); return g ? md.deleteItem(t, g) : t; });
  });
  const put = (due) => done(due ? `Moved to ${dayLabel(due).toLowerCase()}` : 'Filed in Week', [from, THISWEEK], (x) => {
    if (from === THISWEEK) update(THISWEEK, (t) => { const f = md.findItem(t, x); if (!f) return t; const u = md.setItemFields(t, f.line, { due }); return due && due !== f.due ? md.toTop(u, f) : u; });
    else if (due) moveToWeek(from, x, due); else moveTo(from, x, THISWEEK);
  });
  const chip = (label, fn, on = false) => h('button', { type: 'button', class: 'chip' + (on ? ' on' : ''), 'aria-pressed': String(on), onclick: (e) => { if (e.again) return; spent = firstTap; fn(); } }, label);
  // lists as chips, a row a folder, its name in grey at the row's start (a line saved per folder)
  const grouped = (items, name) => {
    const gs = [];
    items.forEach(({ p, folder }, i) => { if (i === 0 || folder !== items[i - 1].folder) gs.push({ name: name(folder, i), ps: [] }); gs.at(-1).ps.push(p); });
    return gs.map((g) => h('div', { class: 'fi-group' }, h('span', { class: 'fi-label' }, g.name.replace(/\s*\/\s*/g, ' › ')), g.ps.map((p) => chip(title(p), () => file(p)))));
  };
  const body = h('div', { class: 'fi-body' });
  const draw = () => {
    const now = new Date(), d = (n) => iso(addDays(now, n)), top = $('.fi-all', body)?.scrollTop || 0;
    const quick = quickPlaces(from);
    body.replaceChildren(week
        ? h('div', { class: 'quick-chips' }, chip('Week', () => { week = false; draw(); }, true),
          [1, 2, 3, 4, 5, 6, 7].map((n) => chip(weekday(d(n)), () => put(d(n)))), chip('No day', () => put(null)))
        : h('div', { class: 'quick-chips' }, plan && plan.length > 1 && h('span', { class: 'fi-split' }, chip(`Split by day (${plan.length})`, split)), quick.map((q) => chip(q.label, () => (q.key === 'week' ? ((week = true), draw()) : q.due ? put(q.due) : file(q.path))))),
      h('div', { class: 'fi-all' },
        recent.length > 0 && grouped(recent.map((p) => ({ p, folder: '' })), () => 'Recent'),
        grouped(lists, (f, i) => f || (i === 0 ? 'Planner' : 'Other')),
        notes.length > 0 && [h('div', { class: 'fi-head' }, 'Collections'), grouped(notes.map((p) => ({ p, folder: fm(p) })), (f) => f || 'Notes')]));
    $('.fi-all', body).scrollTop = top;  // (Week opened: the long list stays where it was)
  };
  const back = h('div', { class: 'sheet-back', onclick: (e) => { if (e.target === back) close(); } },
    h('div', { class: 'sheet file-into', role: 'dialog', 'aria-label': 'File into' },
      h('div', { class: 'sheet-head' }, h('span', { class: 'label' }, 'File into'), h('button', { class: 'quiet', 'aria-label': 'Close', onclick: close }, '×')),
      h('p', { class: 'meta sheet-what' }, many ? `${many.length} items` : h('span', { html: renderInline(vault, it.text.replace(/!\[\[[^\]]+\]\]/g, '')) }).textContent.trim().slice(0, 90)),  // (as its row shows it)
      body));
  if (to && !week) return to === 'today' ? put(iso(new Date())) : file(to);
  draw();
  document.body.append(back);
}

// the iPhone keyboard covers the bottom of the screen without moving it: sheets sit on top of the keyboard (--kb)
// (on scroll too: when the iPhone pans the page to show a field, the old height would put the sheet in the wrong place)
// --vvh: the height of what is on screen. A sheet is never taller than it: when the iPhone pans up to show a field, the
// full height less the keyboard would be too tall by the pan, and the sheet's top went off the screen (Levin, 10 Nov 2026)
let roomWas = 0;
const measureKb = () => {
  const kb = Math.max(0, innerHeight - visualViewport.height - visualViewport.offsetTop);
  // the keyboard came up or changed its height: the line being written is brought back into sight (the room above it is what
  // counts: kb itself also changes while he only moves the page to read)
  if (kb > 80 && Math.abs(visualViewport.height - roomWas) > 1) requestAnimationFrame(() => { const a = document.activeElement; if (a?.matches?.('.sheet input, .sheet textarea, .journal-box textarea')) showCaret(a); });
  // (kept only once it was dealt with, or the keyboard is away: first measured while the page was moved up, the line stayed out of sight)
  if (kb > 80 || innerHeight - visualViewport.height <= 80) roomWas = visualViewport.height;
  document.documentElement.style.setProperty('--kb', kb > 80 ? kb + 'px' : '0px');
  document.documentElement.style.setProperty('--vvh', visualViewport.height + 'px');
  document.documentElement.classList.toggle('kb-open', kb > 80);
};
visualViewport?.addEventListener('resize', measureKb);
visualViewport?.addEventListener('scroll', measureKb);
// typing on the page, the quick bar steps aside: with the keyboard up it came into sight above it whenever the page was
// scrolled, over the text (Levin, 29 Nov 2026: "the bottom bar comes up"); it is back when the typing ends
const typingMark = () => document.documentElement.classList.toggle('typing', !!editingInMain());
document.addEventListener('focusin', typingMark);
document.addEventListener('focusout', () => setTimeout(typingMark, 0));
// typing in a task's text, a scroll with the finger puts the keyboard away (Levin, 29 Nov 2026: "if I'm scrolling, I would
// like the keyboard to go away"); a long text stays open in full. Only a real scroll counts, the page moving under a finger:
// not the iPhone's own move to the caret (no finger down), nor dragging the caret or a selection's handles (the page stays)
// Every time, not only for the first task typed into (Levin, 1 Dec 2026: "only for the first note that I click on. When I
// then click on a different note and scroll down, the keyboard stays"): each touch is followed whatever is focused when it
// starts, the text being typed is looked up as the page moves (any text on the page: a task, its description, a note),
// and the old test of the selection is gone (the iPhone can report a selection after a text is opened for editing, and
// then nothing happened). A scroll is the page moving under a finger by more than 16 px; the caret's handles and the
// iPhone's own move to the caret leave it where it is.
(() => {
  let y0 = null, at0 = 0;
  const at = () => (window.visualViewport ? visualViewport.pageTop : scrollY);
  const typing = () => { const a = document.activeElement; return a && a !== document.body && a.isContentEditable && $('#main')?.contains(a) ? a : null; };
  const check = (y) => {
    if (y0 === null) return;
    const a = typing();
    if (a && Math.abs(at() - at0) > 16 && (y == null || Math.abs(y - y0) > 24)) { y0 = null; a.blur(); }
  };
  document.addEventListener('touchstart', (e) => { y0 = e.touches.length === 1 ? e.touches[0].clientY : null; at0 = at(); }, { passive: true });
  document.addEventListener('touchmove', (e) => check(e.touches[0]?.clientY), { passive: true });
  addEventListener('scroll', () => check(), { passive: true });
  visualViewport?.addEventListener('scroll', () => check());
  const off = () => { y0 = null; };
  document.addEventListener('touchend', off, { passive: true });
  document.addEventListener('touchcancel', off, { passive: true });
})();

// ---------- the sidebar as a drawer: on the phone always, on the Mac when tucked away ----------
const drawerMode = () => isMobile() || !!ui.sideCollapsed;
const openDrawer = () => { if (drawerMode()) { lockScroll(true); document.body.classList.add('drawer-open'); renderTabbar(); $('#side .nav-item.active')?.scrollIntoView({ block: 'nearest' }); } };
const closeDrawer = () => {
  const was = document.body.classList.contains('drawer-open');
  if (was) lockScroll(false);
  document.body.classList.remove('drawer-open');
  if (was && (query || searchOpen)) { query = ''; searchOpen = false; document.activeElement?.blur?.(); renderSide(); }  // leaving ≡ clears its search
  // leaving ≡ shuts every folder opened in it; the one holding the page you are on opens again by itself (Levin, 11 Nov 2026)
  if (was && isMobile() && (Object.keys(ui.open || {}).length || Object.keys(ui.shutOn || {}).length)) { ui.open = {}; ui.shutOn = {}; saveUi(); renderSide(); }
  if ($('.fab')) renderTabbar();
};
// while the panel is open the page behind it stays put (iPhone would otherwise scroll it when a list ends)
let lockedAt = null;
function lockScroll(on) {
  if (!isMobile()) return;
  if (on && lockedAt === null) { lockedAt = scrollY; Object.assign(document.body.style, { position: 'fixed', top: `-${lockedAt}px`, left: '0', right: '0' }); }
  if (!on && lockedAt !== null) { Object.assign(document.body.style, { position: '', top: '', left: '', right: '' }); scrollTo(0, lockedAt); lockedAt = null; }
}
document.addEventListener('click', (e) => { if (e.target.closest?.('#side a')) closeDrawer(); });
function setCollapsed(on) { ui.sideCollapsed = on; saveUi(); closeDrawer(); document.body.classList.toggle('side-collapsed', on); }
// swipe in from the left edge to open it; swipe it back to the left (or tap beside it) to close it.
// On the phone it is a sheet from the bottom: swipe sideways on it to change tab, swipe it down to close it. Pulled
// down, it follows the finger and closes only when let go far enough down (or flicked), as the other sheets; a swipe
// that scrolls its list back up to the top only scrolls (Levin, 8 Nov 2026)
(() => {
  let x0 = null, y0 = 0, closing = false, sheet = false, mode = null, top0 = true, pull = 0, yl = 0, tl = 0, v = 0;
  const free = (el) => !el.closest?.('.swipe-row, .pad-canvas, input, textarea, select, .table-wrap, .week-grid, .quick-chips, .sheet, [contenteditable]');
  document.addEventListener('touchstart', (e) => {
    const t = e.touches[0], open = document.body.classList.contains('drawer-open');
    closing = open; sheet = isMobile(); mode = null;
    if (open && sheet && (!e.target.closest?.('#side') || e.target.closest('input'))) { x0 = null; return; }  // beside it: a tap closes it
    x0 = open || (drawerMode() && !sheet && (t.clientX < 44 || free(e.target))) ? t.clientX : null; y0 = yl = t.clientY;
    tl = e.timeStamp; v = 0; pull = 0; top0 = !e.target.closest?.('#side .nav') || $('#side .nav').scrollTop <= 0;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (x0 === null) return;
    const dx = e.touches[0].clientX - x0, dy = e.touches[0].clientY - y0, side = $('#side');
    if (!mode) { if (Math.abs(dx) < 12 && Math.abs(dy) < 12) return; mode = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'; }
    if (sheet) {
      if (!closing || mode !== 'y') return;  // opening rises on release; a sideways swipe changes tab on release
      const y = e.touches[0].clientY;
      if (e.timeStamp > tl) v = (y - yl) / (e.timeStamp - tl);
      yl = y; tl = e.timeStamp;
      if (dy > 0 && top0 && (!e.target.closest('.nav') || $('#side .nav').scrollTop <= 0)) {
        // typing a search: the pull only puts the keyboard away, the results stay (Levin, 10 Nov 2026); the next one closes
        if (document.activeElement?.matches?.('#side .search')) { document.activeElement.blur(); mode = 'scroll'; return; }
        e.preventDefault(); pull = Math.max(0, dy - 12); side.style.transition = 'none'; side.style.transform = `translateY(${pull}px)`;
      } else { mode = 'scroll'; pull = 0; side.style.transform = ''; }
      return;
    }
    if (mode === 'y') return;  // a scroll, not a swipe
    side.style.transition = 'none';
    side.style.transform = closing ? `translateX(${Math.min(0, dx)}px)` : `translateX(${Math.min(0, dx - side.offsetWidth)}px)`;
  }, { passive: false });
  document.addEventListener('touchend', (e) => {
    if (x0 === null) return;
    const t = e.changedTouches[0], dx = t.clientX - x0, dy = t.clientY - y0, side = $('#side');
    side.style.transition = ''; side.style.transform = '';
    x0 = null;
    if (sheet && closing) {
      if (mode === 'x' && Math.abs(dx) > 50 && Math.abs(dy) < 70) {
        const i = TABS.findIndex(([k]) => k === ui.tab), j = Math.max(0, i) + (dx < 0 ? 1 : -1);
        if (TABS[j]) showTab(TABS[j][0], dx < 0 ? 1 : -1);
      }
      if (mode === 'y' && (pull >= Math.min(120, side.offsetHeight * 0.3) || (v > 0.5 && pull > 24))) closeDrawer();  // else it springs back
      return;
    }
    if (!closing && mode === 'x' && dx > 60 && Math.abs(dy) < Math.max(80, dx * 0.6)) openDrawer();
    if (closing && mode === 'x' && dx < -60 && Math.abs(dy) < 80) closeDrawer();
  });
  document.addEventListener('touchcancel', () => { if (x0 === null) return; x0 = null; const side = $('#side'); side.style.transition = ''; side.style.transform = ''; });
})();

// the write button's icon: the pixel flame (Levin's pick, 7 Nov 2026)
const writeIcon = () => h('span', { class: 'tb-flame', 'aria-hidden': 'true', html: '<svg viewBox="0 1 12 11" width="100%" height="100%" shape-rendering="crispEdges"><path fill="currentColor" d="M5 2h1v1h-1zM6 2h1v1h-1zM5 3h1v1h-1zM6 3h1v1h-1zM5 4h1v1h-1zM6 4h1v1h-1zM7 4h1v1h-1zM9 4h1v1h-1zM3 5h1v1h-1zM4 5h1v1h-1zM5 5h1v1h-1zM7 5h1v1h-1zM8 5h1v1h-1zM9 5h1v1h-1zM3 6h1v1h-1zM4 6h1v1h-1zM7 6h1v1h-1zM8 6h1v1h-1zM9 6h1v1h-1zM2 7h1v1h-1zM3 7h1v1h-1zM8 7h1v1h-1zM9 7h1v1h-1zM3 8h1v1h-1zM8 8h1v1h-1zM9 8h1v1h-1zM3 9h1v1h-1zM4 9h1v1h-1zM7 9h1v1h-1zM8 9h1v1h-1zM4 10h1v1h-1zM5 10h1v1h-1zM6 10h1v1h-1zM7 10h1v1h-1z"/><path fill="currentColor" opacity=".55" d="M6 5h1v1h-1zM5 6h1v1h-1zM6 6h1v1h-1zM4 7h1v1h-1zM5 7h1v1h-1zM6 7h1v1h-1zM7 7h1v1h-1zM4 8h1v1h-1zM5 8h1v1h-1zM6 8h1v1h-1zM7 8h1v1h-1zM5 9h1v1h-1zM6 9h1v1h-1z"/></svg>' });

// ---------- the Mac: the flame bottom right; the phone has it in its quick bar ----------
function renderTabbar() {
  if (!vault.backend) { $('.fab')?.remove(); $('.pages')?.remove(); return; }
  if (!$('.fab')) document.body.append(h('button', { class: 'fab', 'aria-label': 'Write something down (N)', title: 'Write something down (N)', onclick: () => openQuickAdd() }, writeIcon()));
  if (!$('body > .to-top')) document.body.append(toTop());
  renderPages();
}

// the phone's quick bar, on every page (Levin, 8 Nov 2026): ≡ on the left, the flame on the right, and between them
// symbols for the pages he keeps at hand; swipe sideways anywhere to go to the next or previous one.
// Long-press a page or list (here or in ≡) to add it to the bar or take it off; at most six.
// (11 Nov 2026: Recent left the bar for a card in the Lab, so the bar's symbols can be larger)
const BAR_DEFAULT = ['lab', 'day', 'week', 'todo', 'shopping'], BAR_MAX = 6;
const barKey = (path) => ({ [THISWEEK]: 'week', [TASKS]: 'todo', 'Lists/Shopping.md': 'shopping', [INBOX]: 'lab' })[path] || path;
const barKeys = () => {
  if (ui.bar && !ui.barLab) {  // once (8 Nov 2026): the Filer is in the Lab now; its place goes to the Lab, the Lab's to Recent
    ui.bar = [...new Set(ui.bar.map((k) => (k === 'filer' ? 'lab' : k === 'calendar' ? null : k)).filter(Boolean))];
    if (!ui.bar.includes('recent') && ui.bar.length < BAR_MAX) ui.bar.push('recent');
    ui.barLab = true; saveUi();
  }
  if (ui.bar && !ui.barNoRecent) { ui.bar = ui.bar.filter((k) => k !== 'recent'); ui.barNoRecent = true; saveUi(); }
  return ui.bar || BAR_DEFAULT;
};
function BAR() {
  const pages = PAGES();
  return barKeys().map((k) => pages.find((pg) => pg.key === k)
    || (vault.exists(k) && { key: k, label: title(k), href: fileHref(k), on: (r) => r.view === 'file' && r.path === k, count: () => md.fileType(k, vault.read(k) || '') === 'list' ? md.countOpen(vault.read(k) || '') || '' : '' })).filter(Boolean);
}
// the menu line that adds a page to the bar or takes it off (phone only: the Mac has no bar)
function barToggle(key) {
  if (!isMobile()) return null;
  const keys = barKeys(), on = keys.includes(key);
  return [on ? 'Remove from the bar' : 'Add to the bar', () => {
    if (!on && keys.length >= BAR_MAX) return toast('The bar is full: remove one first');
    ui.bar = on ? keys.filter((k) => k !== key) : [...keys, key]; saveUi(); renderPages();
  }];
}
// pixel symbols, drawn row by row (# = a pixel), like the flame
// an empty place (a list with nothing open, the Filer with no cards, no open questions): a small tick and a word,
// in a quiet panel, instead of a blank box (Levin, 8 Nov 2026)
const emptyState = (text) => h('div', { class: 'empty-state' }, h('span', {}, text));
const pix = (rows) => `<svg viewBox="0 0 ${rows[0].length} ${rows.length}" width="100%" height="100%" shape-rendering="crispEdges"><path fill="currentColor" d="${rows.flatMap((row, y) => [...row].map((c, x) => (c === '#' ? `M${x} ${y}h1v1h-1z` : ''))).join('')}"/></svg>`;
const ICONS = {
  enter: ['............', '.........##.', '.........##.', '.........##.', '...#.....##.', '..##.....##.', '.##########.', '.##########.', '..##........', '...#........', '............', '............'],
  filer: ['............', '..########..', '..#......#..', '.#........#.', '.#........#.', '#..........#', '####....####', '#..#....#..#', '#...####...#', '#..........#', '############', '............'],
  day: ['.....##.....', '.#...##...#.', '..#......#..', '....####....', '...######...', '##.######.##', '##.######.##', '...######...', '....####....', '..#......#..', '.#...##...#.', '.....##.....'],
  week: ['...#....#...', '.##########.', '.##########.', '.#........#.', '.#........#.', '.#.######.#.', '.#.######.#.', '.#........#.', '.#........#.', '.#........#.', '.##########.', '............'],
  todo: ['............', '.###........', '.#.#.######.', '.###........', '............', '.###........', '.#.#.######.', '.###........', '............', '.###........', '.#.#.######.', '.###........'],
  shopping: ['............', '##..........', '.#..........', '.##########.', '..#.......#.', '..#.......#.', '...#######..', '...#........', '...########.', '............', '...##...##..', '...##...##..'],
  lab: ['...######...', '....#..#....', '....#..#....', '....#..#....', '...#....#...', '...#....#...', '..#......#..', '..#.####.#..', '.#.######.#.', '.#.######.#.', '.##########.', '............'],
  calendar: ['...#....#...', '.##########.', '.##########.', '.#........#.', '.#.##..##.#.', '.#.##..##.#.', '.#........#.', '.#.##..##.#.', '.#.##..##.#.', '.#........#.', '.##########.', '............'],
  recent: ['....####....', '..##....##..', '.#........#.', '.#...#....#.', '#....#.....#', '#....#.....#', '#....####..#', '#..........#', '.#........#.', '.#........#.', '..##....##..', '....####....'],
  heart: ['............', '.###....###.', '#####..#####', '############', '############', '############', '.##########.', '..########..', '...######...', '....####....', '.....##.....', '............'],
  done: ['............', '............', '..........##', '.........##.', '........##..', '##.....##...', '.##...##....', '..##.##.....', '...###......', '....#.......', '............', '............'],
  back: ['............', '.....#......', '....##......', '...##.......', '..##........', '.##########.', '.##########.', '..##........', '...##.......', '....##......', '.....#......', '............'],
  search: ['..####......', '.######.....', '##....##....', '##....##....', '##....##....', '##....##....', '.######.....', '..######....', '......###...', '.......###..', '........###.', '.........##.'],
  undo: ['............', '...#........', '..##........', '.########...', '.#########..', '..##.....##.', '...#......##', '..........##', '..........##', '.........##.', '...#######..', '...######...'],
  moon: ['............', '...###......', '..###.......', '.###........', '.###........', '.###........', '.####.......', '.#####....#.', '.##########.', '..########..', '...######...', '............'],
  gear: ['.....##.....', '.##.####.##.', '.##########.', '..########..', '.####..####.', '####....####', '####....####', '.####..####.', '..########..', '.##########.', '.##.####.##.', '.....##.....'],
  page: ['.#######....', '.#.....##...', '.#.....#.#..', '.#.....####.', '.#........#.', '.#.######.#.', '.#........#.', '.#.######.#.', '.#........#.', '.#.######.#.', '.#........#.', '.##########.'],
};
// up: the back arrow turned to point upwards
ICONS.up = ICONS.back.map((_, y) => ICONS.back.map((row) => row[y]).join(''));
// file into: the back arrow turned to point right, its shaft dashed, as the ⇢ it replaces in the task sheet (8 Dec 2026)
ICONS.file = ICONS.back.map((row, y) => { const r = [...row].reverse().join(''); return y === 5 || y === 6 ? '.##.##.####.' : r; });
// close: an ×, for the picture shown full screen (8 Dec 2026)
ICONS.close = ['............', '.##......##.', '.###....###.', '..###..###..', '...######...', '....####....', '....####....', '...######...', '..###..###..', '.###....###.', '.##......##.', '............'];
// back to the top of a long page (Levin, 24 Nov 2026): a small ↑ that shows once you have scrolled well down
const toTop = () => h('button', { type: 'button', class: 'to-top', 'aria-label': 'Back to the top', title: 'Back to the top', onclick: () => scrollTo({ top: 0, behavior: 'smooth' }) },
  h('span', { class: 'pg-icon', 'aria-hidden': 'true', html: pix(ICONS.up) }));
{ const far = () => document.body.classList.toggle('far-down', scrollY > innerHeight * 1.2);
  addEventListener('scroll', far, { passive: true }); addEventListener('resize', far); addEventListener('hashchange', () => setTimeout(far, 50)); }
const footIcon = (rows) => h('span', { class: 'fi', 'aria-hidden': 'true', html: pix(rows) });
const SWIPE = () => BAR();
function renderPages() { try { renderPagesNow(); } catch (err) { console.error(err); } }
function renderPagesNow() {
  const r = route(), pages = SWIPE(), at = pages.findIndex((pg) => pg.on(r)), n = freshIn('planner') + freshIn('collections');
  const pagePath = (k) => ({ week: THISWEEK, todo: TASKS, shopping: SHOP })[k] || (vault.exists(k) ? k : null);
  document.body.classList.toggle('has-pages', true);
  let bar = $('.pages');
  if (!bar) bar = document.body.appendChild(h('nav', { class: 'pages', 'aria-label': 'Quick bar' }));
  bar.replaceChildren(
    h('button', { class: 'pg pg-menu' + (document.body.classList.contains('drawer-open') ? ' on' : ''), 'aria-label': 'Planner, Lists and Collections', onclick: toggleMoreMenu },
      h('span', { class: 'menu-lines', 'aria-hidden': 'true' }), n ? h('i', { class: 'tb-badge', 'aria-label': `${n} new` }, String(n)) : null),
    // the pages in a group of their own, centred, with room on both sides: ≡ and the flame stand apart
    h('div', { class: 'pg-mid' }, pages.map((pg, i) => h('a', { class: 'pg pg-page' + (i === at ? ' on' : ''), href: pg.href, 'aria-label': pg.label, title: pg.label, 'aria-current': i === at ? 'page' : null,
      oncontextmenu: (e) => contextMenu(e, [barToggle(pg.key)]),
      onclick: (e) => { if (i === at) { e.preventDefault(); if ($('.week') && weekSel) { weekSel = null; renderMain(); } scrollTo({ top: 0, behavior: 'smooth' }); } else pageDir = i > at ? 1 : -1; } },
      h('span', { class: 'pg-icon', 'aria-hidden': 'true', html: pix(ICONS[pg.key] || ICONS.page) }),
      (() => {  // red: cards Stella filed on a list (no plain counts: Levin, 11 Nov 2026)
        const f = pg.key !== 'lab' && pagePath(pg.key) ? freshCount(pagePath(pg.key)) : 0;
        return f ? h('i', { class: 'tb-badge pg-new', 'aria-label': `${f} new` }, String(f)) : null;
      })()))),
    h('button', { class: 'pg pg-write', 'aria-label': 'Write something down', onclick: () => openQuickAdd() }, writeIcon()),
    // one page back, above the flame for the right thumb (Levin, 9 Nov 2026); only when there is a page to go back to
    depth > 0 ? h('button', { class: 'pg-back', 'aria-label': 'Back', title: 'Back', onclick: () => { pageDir = -1; history.back(); } },
      h('span', { class: 'pg-icon', 'aria-hidden': 'true', html: pix(ICONS.back) })) : '');
}
// a sheet (a task's details, Stella, the Index …) pulled down at its top follows the finger and closes only when let go
// far enough down (or flicked); a short pull springs back. A swipe that scrolls back up to the top only scrolls: the
// pull starts in a new touch at the top (Levin, 8 Nov 2026). Pulling inside a text field or a drawing only moves that
// (a list that scrolls inside the sheet, as the flame's list of lists, counts: scrolled down, a pull only scrolls it back)
(() => {
  let y0 = null, sh = null, top0 = false, pull = 0, yl = 0, tl = 0, v = 0;
  const scrolled = (el) => { for (let n = el; n && n !== sh.parentElement; n = n.parentElement) if (n.scrollTop > 0) return true; return false; };
  const settle = (el) => { el.style.transition = 'transform .2s ease'; el.style.transform = ''; setTimeout(() => { if (!el.style.transform) el.style.transition = ''; }, 220); };
  document.addEventListener('touchstart', (e) => {
    if (sh && pull) settle(sh);  // (a second finger: the sheet goes back to its place)
    y0 = null; pull = 0; sh = e.target.closest?.('.sheet');
    if (!sh || e.touches.length > 1 || e.target.closest('textarea, input, select, .pad-canvas, [contenteditable="true"]')) return;
    y0 = yl = e.touches[0].clientY; tl = e.timeStamp; v = 0; top0 = !scrolled(e.target);
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (y0 === null || !sh) return;
    const y = e.touches[0].clientY, dy = y - y0;
    if (e.timeStamp > tl) v = (y - yl) / (e.timeStamp - tl);
    yl = y; tl = e.timeStamp;
    if (!pull && (!top0 || dy < 8 || scrolled(e.target))) return;
    e.preventDefault();
    pull = Math.max(0, dy - 8);
    sh.style.transition = 'none'; sh.style.transform = `translateY(${pull}px)`;
  }, { passive: false });
  const end = (cancel) => {
    const el = sh, p = pull;
    y0 = null; pull = 0;
    if (!el || !p) return;
    if (cancel || (p < Math.min(120, el.offsetHeight * 0.3) && !(v > 0.5 && p > 24))) return settle(el);
    el.style.transition = 'transform .18s ease'; el.style.transform = 'translateY(110%)';
    setTimeout(() => {
      const back = el.closest('.sheet-back'); if (!back) return;
      back.dispatchEvent(new MouseEvent('click', { bubbles: true }));  // the sheet's own close (as a tap beside it)
      // it did not close (a quote still without its author): back up it comes, or the page stayed grey with nothing on it
      const stays = () => { if (!back.isConnected) return; if (back.dataset.saving) { setTimeout(stays, 60); return; } settle(el); };
      setTimeout(stays, 60);
    }, 170);
  };
  document.addEventListener('touchend', () => end(false));
  document.addEventListener('touchcancel', () => end(true));
})();
let pageDir = 0;  // which side the next page slides in from
// the phone's own back and forward swipes from the screen's edges are switched off (Levin, 8 Nov 2026: a swipe on a
// collection opens ≡ and must not also take you back to the page before); our swipes below still run. Switching an edge off
// also stops scrolling there, and the right edge is where his thumb rests (22 Dec 2026): it is off only while there is a
// page to go forward to, right after Back
document.addEventListener('touchstart', (e) => {
  const x = e.touches[0]?.clientX ?? 50;
  if (isMobile() && (x < 24 || (x > innerWidth - 24 && depth < far)) && !e.target.closest?.('button, a, input, textarea, select, label, [contenteditable="true"], .pages, .sheet-back, #side')) e.preventDefault();
}, { passive: false });
(() => {
  let x0 = null, y0 = 0, horiz = false;
  // (a note's text can be edited in place, but only the block being edited keeps the swipe from starting)
  const blocked = (el) => el.closest?.('input, textarea, select, [contenteditable="true"]:focus, .pad-canvas, .table-wrap, .sheet, .sheet-back, #side, .pages, .drag-ghost, .ws-fixed');  // (Week's day row swipes days, the Filer's card files)
  const straight = () => { const pg = $('#main > .page'); if (pg?.style.transform) { pg.style.transition = 'transform .15s ease, opacity .15s ease'; pg.style.transform = ''; pg.style.opacity = ''; } };
  // broken off (a second finger, the palm, the iPhone takes the touch): the page goes back to its place
  document.addEventListener('touchcancel', () => { if (x0 !== null) { x0 = null; straight(); } });
  document.addEventListener('touchstart', (e) => {
    if (x0 !== null) straight();
    x0 = null;
    // nor while any text is being edited or selected: dragging a selection's handle is no swipe (Levin, 11 Nov 2026)
    const ae = document.activeElement, editing = ae?.matches?.('input, textarea, select, [contenteditable="true"], [contenteditable="plaintext-only"]') || !document.getSelection()?.isCollapsed;
    if (!isMobile() || !document.body.classList.contains('has-pages') || document.body.classList.contains('drawer-open') || e.touches.length > 1 || blocked(e.target) || editing) return;
    if (e.touches[0].clientX >= 44 && e.target.closest?.('.sort-card')) return;  // the Filer's card has swipes of its own (they begin 44 px from the left edge)
    x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; horiz = false;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (x0 === null || drag) return;
    const dx = e.touches[0].clientX - x0, dy = e.touches[0].clientY - y0;
    if (!horiz && Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.5) horiz = true;
    if (!horiz && Math.abs(dy) > 14) { x0 = null; return; }  // a scroll
    // the page follows the finger only when the swipe changes page (not when it opens ≡)
    if (horiz && !opensMenu(dx)) { const pg = $('#main > .page'); if (pg) { pg.style.transition = 'none'; pg.style.transform = `translateX(${dx * 0.35}px)`; pg.style.opacity = String(1 - Math.min(0.4, Math.abs(dx) / 600)); } }
  }, { passive: true });
  // Levin, 8 Nov 2026: a swipe to the right (finger moving right) opens ≡, from the Filer and from every page that is not
  // in the bar; on the bar's other pages (Today, Week, General, Shopping) it goes to the page before. A swipe to the
  // left goes to the next page in the bar, from Shopping round to the Filer.
  const here = () => SWIPE().findIndex((p) => p.on(route()));
  const opensMenu = (dx) => dx > 0 && here() <= 0;
  document.addEventListener('touchend', (e) => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0, pg = $('#main > .page');
    x0 = null;
    if (pg) { pg.style.transition = 'transform .15s ease, opacity .15s ease'; pg.style.transform = ''; pg.style.opacity = ''; }
    if (!horiz || drag || Math.abs(dx) < 70) return;
    if (opensMenu(dx)) { toggleMoreMenu(); return; }
    const pages = SWIPE(), at = here(), next = at >= 0 && pages.length > 1 && pages[dx < 0 ? (at + 1) % pages.length : at - 1];
    if (!next) return;
    pageDir = dx < 0 ? 1 : -1;
    location.hash = next.href;
  });
})();

// ---------- quick destinations: where a new card goes, picked while writing (none = the Filer) ----------
// a tap beside a sheet closes it only when the press began beside it too: marking text in a field and letting go of the
// mouse beside the sheet closed it and lost the text (Levin, 24 Nov 2026)
let pressedOn = null;
document.addEventListener('pointerdown', (e) => { pressedOn = e.target; }, true);
document.addEventListener('click', (e) => {
  if (e.isTrusted && e.target.classList?.contains('sheet-back') && pressedOn !== e.target) { e.stopPropagation(); e.preventDefault(); }
}, true);
// what was typed in a sheet that closed without saving comes back when the sheet opens again (Levin, 24 Nov 2026: "when
// the window glitch-closes ... it should save the content rather than losing it")
const drafts = {};
let quickTarget = null, quickPicked = null;  // quickPicked: a list chosen under ⋯
const QUICK = () => {
  const now = new Date(), r = route();
  // on a list's page, that list comes first (and is picked when the sheet opens)
  // (and on any note in Collections: the flame offers an entry in it; Levin, 16 Nov 2026)
  const here = r.view === 'file' && ![INBOX, THISWEEK, TASKS, 'Lists/Shopping.md', TELL_SMO, JOURNAL].includes(r.path)
    && (md.fileType(r.path, vault.read(r.path) || '') === 'list' || section(r.path) === 'Notes');
  return [
    here && { key: 'here', label: title(r.path), path: r.path },
    quickPicked && quickPicked !== (here && r.path) && { key: 'picked', label: title(quickPicked), path: quickPicked },
    { key: 'today', label: 'Today', path: THISWEEK, due: iso(now) },
    { key: 'week', label: 'Week', path: THISWEEK },  // Week and General: Levin's names (8 Nov 2026)
    { key: 'tasks', label: 'General', path: TASKS },
    { key: 'shopping', label: 'Shopping', path: 'Lists/Shopping.md' },
    { key: 'smo', label: title(TELL_SMO), path: TELL_SMO },
    { key: 'journal', label: 'Journal', path: JOURNAL },  // (Levin, 22 Dec 2026)
    // no Stella chip (Task, Research topic) since 29 Nov 2026: Stella and Claude are never prompted from Mother Flame
  ].filter((q) => q && (q.path === JOURNAL || vault.exists(q.path)));
};
// every other list a card can be filed into, under ⋯, in the sidebar's order (Levin, 8 Nov 2026): the planner's own
// lists, then the folders as arranged there (sub-folders after their folder), then the lists in no folder
function fileable() {
  const all = vault.list().map((f) => f.path).filter((p) => /\.md$/i.test(p)
    && ![INBOX, THISWEEK, TASKS, 'Lists/Shopping.md', TELL_SMO, DAILIES].includes(p)
    && !HIDDEN.includes(section(p)) && ['planner', 'lists'].includes(area(p)) && md.fileType(p, vault.read(p) || '') === 'list');
  const folderOf = (p) => (area(p) === 'planner' ? null : md.splitFrontmatter(vault.read(p) || '').data.folder || null);
  const planner = all.filter((p) => area(p) === 'planner').sort(byOrder), loose = all.filter((p) => area(p) !== 'planner' && !folderOf(p)).sort(byOrder);
  const folders = [...new Set(all.map(folderOf).filter(Boolean))];
  const tops = sortFolders([...new Set(folders.map((f) => f.split('/')[0].trim()))]);
  const ordered = tops.flatMap((top) => [top, ...folders.filter((f) => f.split('/')[0].trim() === top && f.includes('/')).sort()]);
  return [...planner.map((p) => ({ p, folder: '' })),
    ...ordered.flatMap((f) => all.filter((p) => folderOf(p) === f).sort(byOrder).map((p) => ({ p, folder: f }))),
    ...loose.map((p) => ({ p, folder: '' }))];
}
let quickDay = null;  // with This week picked: which day (none = no day yet)
function quickChips(redraw) {
  const now = new Date(), d = (n) => iso(addDays(now, n));
  // This week picked: only it stays (tap it again to go back), with the coming days to choose from
  const keep = (e) => e.preventDefault();  // a chip never takes the focus from the text: the keyboard stays up
  if (quickTarget === 'week') return h('div', {},
    h('div', { class: 'quick-chips', role: 'group', 'aria-label': 'Which day' },
      h('button', { type: 'button', class: 'chip on', 'aria-pressed': 'true', onpointerdown: keep, onmousedown: keep, onclick: () => { quickTarget = null; quickDay = null; redraw(); } }, 'Week'),
      // the next seven days from tomorrow, by name (Levin, 8 Nov 2026: Today has its own chip; always the days that come next)
      [1, 2, 3, 4, 5, 6, 7].map((n) => h('button', { type: 'button', class: 'chip' + (quickDay === d(n) ? ' on' : ''), 'aria-pressed': String(quickDay === d(n)), onpointerdown: keep, onmousedown: keep,
        onclick: () => { quickDay = quickDay === d(n) ? null : d(n); redraw(); } }, weekday(d(n))))));
  const chip = (label, on, fn, extra = {}) => h('button', { type: 'button', class: 'chip' + (on ? ' on' : ''), 'aria-pressed': String(on), onclick: fn, onpointerdown: keep, onmousedown: keep, ...extra }, label);
  // ⋯: every other list, one tap to pick it
  if (quickTarget === 'pick') return h('div', {},
    h('div', { class: 'quick-pick fi-all', role: 'group', 'aria-label': 'Another list' },
      h('div', { class: 'fi-group' }, chip('⋯', true, () => { quickTarget = null; redraw(); }, { 'aria-label': 'Back', title: 'Back' })),
      // a row a folder, its name in grey at the row's start, as in File into (Levin, 10 Nov 2026)
      (() => { const all = fileable(), gs = [];
        all.forEach(({ p, folder }, i) => { if (i === 0 || folder !== all[i - 1].folder) gs.push({ name: folder, ps: [] }); gs.at(-1).ps.push(p); });
        return gs.map((g) => h('div', { class: 'fi-group' }, g.name && h('span', { class: 'fi-label' }, g.name.replace(/\s*\/\s*/g, ' › ')),
          g.ps.map((p) => chip(title(p), quickPicked === p, () => { quickPicked = p; quickTarget = 'picked'; redraw(); })))); })()));
  return h('div', {},
    h('div', { class: 'quick-chips', role: 'group', 'aria-label': 'Where it goes' },
      // the Filer first: picked while nothing else is (that is where a card goes by default)
      chip(PAD, !quickTarget, () => { quickTarget = null; quickDay = null; redraw(); }),
      QUICK().filter((q) => !q.under).map((q) => chip(q.chip || q.label, quickTarget === q.key, () => { quickTarget = quickTarget === q.key ? null : q.key; quickDay = null; redraw(); })),
      chip('⋯', false, () => { quickTarget = 'pick'; redraw(); }, { 'aria-label': 'Another list', title: 'Another list' })));
}
// a written card goes to the picked place (a day prefix still wins over Today/Tomorrow), or onto the Filer
function placeCard(text, due, notes = '') {
  let q = QUICK().find((x) => x.key === quickTarget);
  // a plan for several days ("Monday gym, Wednesday dentist") goes via the Filer, where Stella splits it into days
  // (until 17 Dec 2026 a plan for several days went via the Filer, where Stella split it; now it goes where he picked)
  const d = due || q?.due || (q?.key === 'week' ? quickDay : null);
  const path = q ? (q.path === TASKS && d ? THISWEEK : q.path) : INBOX;  // a day sends it to This week, never into the backlog
  if (path === SHOP) { update(SHOP, (t) => shopAdd(t, text)); quickTarget = null; return q.label; }
  if (path === JOURNAL) { addToJournal([text, notes].filter(Boolean).join('\n')); quickTarget = null; return q.label; }
  // a note in Collections: the entry goes at its end, as a list item if the note ends with a list, else as a paragraph
  if (q && section(path) === 'Notes' && md.fileType(path, vault.read(path) || '') !== 'list') {
    update(path, (t) => {
      const body = t.replace(/\s*$/, ''), last = body.split('\n').at(-1) || '', li = last.match(/^(- \[[ xX]\] |- |\* )/);
      const extra = notes.trim() ? notes.trim().split('\n').map((n) => (li ? '\t' : '') + n.trim()).join('\n') : '';
      return li ? `${body}\n${li[1].replace(/\[[xX]\]/, '[ ]')}${text}${extra ? '\n' + extra : ''}\n` : `${body}${body.trim() ? '\n\n' : ''}${text}${extra ? '\n\n' + extra : ''}\n`;
    });
    quickTarget = null; quickDay = null; quickPicked = null;
    return q.label;
  }
  update(path, (t) => {
    // a list of plain items (no tick boxes) gets a plain item
    const segs = md.parseList(t), checkbox = segs.some((x) => x.kind === 'item' && x.checkbox) || !segs.some((x) => x.kind === 'item');
    t = md.addItem(t, text + (d ? ` 📅 ${d}` : ''), { top: true, checkbox });
    const item = notes.trim() && md.parseList(t).find((x) => x.kind === 'item');
    return item ? md.setItemNotes(t, item, notes) : t;
  });
  quickTarget = null; quickDay = null; quickPicked = null;
  return q ? q.label : null;
}

// ≡ in the bar: the sheet with Planner and Collections, on the tab last picked in it (Levin, 10 Nov 2026)
function toggleMoreMenu() {
  if (document.body.classList.contains('drawer-open')) { closeDrawer(); return; }
  renderSide(); openDrawer();
}

// quick capture from any page: text or voice, onto the Filer (a day prefix still sets the date)
// writing something down, from any page: text, voice, a drawing, and where it goes (none = the Filer)
function openQuickAdd(preset = null) {
  // (Safari tells a field nothing when its sheet is taken away: it is left first, so what was typed is written)
  if ($('.task-sheet')) document.activeElement?.blur?.();
  $('.sheet-back')?.remove();
  // on a log with its own new-entry form (Event, Quote, Polaroid, Art and Sauna Log), the flame opens that form
  // (Levin, 16 Nov 2026), on the phone and the Mac
  { const rr = route();
    if (!preset && rr.view === 'file') {
      if (LOGS[rr.path]) return openLogEntry(rr.path, LOGS[rr.path]);
      if (rr.path === ART) return openArtNew(rr.path);
      if (rr.path === SAUNA) return openSaunaNew(rr.path);
      if (COLL[rr.path]) return openCollEntry(rr.path);
      if (rr.path === PAYMENTS) return openPayment(rr.path);
      // a table note (a tracker): the flame opens its entry form, as the "+ New entry" button did
      if (md.fileType(rr.path, vault.read(rr.path) || '') === 'tracker' && md.parseTables(vault.read(rr.path) || '').length) {
        const k = `${rr.path}#0`;
        if (!ui.entryOpen?.[k]) { (ui.entryOpen ||= {})[k] = true; saveUi(); renderMain(); }
        requestAnimationFrame(() => { const f = $('form.entry input'); f?.scrollIntoView({ block: 'center' }); f?.focus(); });
        return;
      }
    } }
  // on a list's page, that list is picked (This week, General To-Do, Shopping or any other list); a menu can pick one too
  const r = route(), here = r.view === 'file' && QUICK().find((q) => q.path === r.path && !q.due);
  quickPicked = null;
  // (and on Today, Today: Levin, 13 Nov 2026)
  // on the Journal's page the sheet and the box on the page are one: what is written, spoken or drawn in one is in the other
  const onJournal = r.view === 'file' && r.path === JOURNAL, toJournal = () => quickTarget === 'journal';
  quickTarget = preset || (onJournal ? 'journal' : here ? here.key : r.view === 'day' ? 'today' : null);
  // on another page, what waits in the journal's box stays there and comes back when the sheet closes
  const away = onJournal ? {} : { voice: voice?.journal && voice, pad: pad?.journal && pad, open: drawOpen };
  if (away.voice) voice = null;
  if (away.pad) { pad = null; drawOpen = false; }
  const close = (keep) => {
    live?.rec.abort(); live = null; back.remove(); window.__sheetRedraw = null;
    if (keep !== true) { pad = null; drawOpen = false; }
    if (away.pad) { pad = away.pad; drawOpen = away.open; }
    if (away.voice && !voice) voice = away.voice;
    else if (away.voice) saveVoice(away.voice, new Date(Date.now() - 1000)).then((e) => addToJournal(e));  // (both wait: the journal's goes in)
  };
  // a tap beside the sheet or Escape keeps what was typed for next time; sending it clears it
  const leave = () => {
    if (onJournal && toJournal()) { keepJournalDraft(area.value); close(true); redrawCapture(); return; }
    drafts.qa = area.value.trim() ? area.value : ''; close();
  };
  // like Google Tasks: the keyboard's return key sends it (Shift+Return on the Mac starts a line of notes)
  const area = h('textarea', { rows: 1, placeholder: 'New card', class: 'qa-text', 'aria-label': 'New card', enterkeyhint: 'done',
    title: 'MO:, morgen:, 7.11: at the start sets the day',
    // (in the journal Return starts a new line: ✓ adds the entry, or Cmd+Return)
    oninput: () => grow(area), onkeydown: (e) => { shiftHeld = e.shiftKey && !TOUCH; if (toJournal()) sendOnCmdEnter(() => submit())(e); else sendOnEnter(() => submit())(e); },
    // while dictating, the iPhone's tick arrives as a line break, not as Return: it files the card too (Levin, 11 Nov 2026)
    onbeforeinput: (e) => { if (!toJournal() && /^insert(LineBreak|Paragraph)$/.test(e.inputType) && !shiftHeld) { e.preventDefault(); submit(); } } });
  let shiftHeld = false;
  const body = h('div', {});
  // (wrapped in h() so an empty slot stays empty: replaceChildren would print "null")
  const draw = () => {
    const typing = document.activeElement === area;
    if (toJournal() && live) live.rec.stop();
    area.placeholder = toJournal() ? 'Today’s entry' : 'New card'; area.enterKeyHint = toJournal() ? 'enter' : 'done';
    body.replaceChildren(h('div', {},
      drawOpen && pad?.canvas,
      !drawOpen && pad?.box && h('div', { class: 'sketch-chip' },
        h('img', { src: padImage().toDataURL(), alt: 'Drawing', title: 'Keep drawing', onclick: toggleDraw }),
        h('button', { type: 'button', class: 'quiet', 'aria-label': 'Remove drawing', onclick: clearPad }, '×')),
      voiceChip(() => draw()), recSaid(),
      quickChips(() => draw()),
      h('div', { class: 'capture-tools qa-tools' },
        // speaking writes into the field as you talk; where the phone can't, it records and GitHub writes it out later
        // (the journal always records: the recording is kept, and a long one is not cut off)
        SR && !liveFailed && !toJournal() ? liveButtons(area, () => draw()) : recordButton(),
        h('button', { type: 'button', class: 'pen' + (drawOpen ? ' on' : ''), 'aria-label': drawOpen ? 'Close drawing' : 'Draw', 'aria-pressed': String(drawOpen), onclick: toggleDraw }, penIcon()),
        drawOpen && h('button', { type: 'button', class: 'quiet clear-pad', 'aria-label': 'Clear the drawing', title: 'Clear', onclick: clearPad }, '⌫'),
        h('button', { class: 'send', 'aria-label': 'Add', title: 'Add (Return)', onclick: submit }, h('i', { class: 'tick-icon', 'aria-hidden': 'true' })))));
    if (drawOpen) setTimeout(fitPad, 0);
    if (typing && document.activeElement !== area) area.focus({ preventScroll: true });
    if (typing) requestAnimationFrame(() => showCaret(area));  // (the tools or the pen took some of the field's height)
  };
  async function submit() {
    const speaking = recording && (!recording.own || toJournal());  // (what is being said to the journal does not end up in a task)
    if (speaking) { await stopRecording(); if (recNote) return; }  // (nothing was recorded: the sheet stays and says so; a second tap sends the text)
    live?.rec.stop(); live = null;
    if (toJournal()) {
      if (!await sendToJournal(area.value)) return;
      if (onJournal) keepJournalDraft('');
      drafts.qa = ''; close(); if (onJournal) redrawCapture(); else toast('Added to Journal');
      return;
    }
    const [first = '', ...rest] = area.value.trim().split('\n');
    const drawn = pad?.box;
    if (!first.trim() && !voice && !drawn) return;
    const now = new Date();
    let { text, due } = parseCapture(first.trim(), now);
    text = [text, ...await captured(now)].filter(Boolean).join(' ');
    const where = placeCard(text, due, rest.join('\n'));
    drafts.qa = ''; close(); toast(where ? `Added to ${where}` : 'On the Filer');
  }
  const back = h('div', { class: 'sheet-back', onclick: (e) => { if (e.target === back) leave(); } },
    h('div', { class: 'sheet qa', role: 'dialog', 'aria-label': 'Write something down' },
      area, body));
  const draft = onJournal ? ui.journalDraft : drafts.qa;
  if (draft) { area.value = draft; requestAnimationFrame(() => grow(area)); }
  window.__sheetRedraw = draw;
  draw();
  document.body.append(back);
  // focused at once, inside the tap: the iPhone only brings up the keyboard then
  area.focus({ preventScroll: true });
}

// ---------- a task's details, in a sheet from the bottom (as in Google Tasks) ----------
const REPEATS = [['every day', 'Daily'], ['every weekday', 'Weekdays'], ['every week', 'Weekly'], ['every month', 'Monthly'], ['every year', 'Yearly']];
// A field as tall as its text. To be measured it collapses for a moment; what is around it was then shorter than it was
// scrolled, so Safari put the sheet back to its top at every letter, and left it there (Levin, 21 Dec 2026: "as soon as I
// begin typing again, it jumps up to the very top of the page"). So each scroll position is put back at once
// a sheet that has to store a picture first takes a moment to close: meanwhile it neither saves twice nor comes back up
const saveOnce = (sheetBack, fn) => { let on = false; return async () => { if (on) return; on = true; const b = sheetBack(); b.dataset.saving = '1'; try { await fn(); } finally { on = false; delete b.dataset.saving; } }; };
function grow(el) {
  const at = [];
  for (let n = el; n; n = n.parentElement) if (n.scrollTop) at.push([n, n.scrollTop]);
  el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px';
  for (const [n, y] of at) if (n.scrollTop !== y) n.scrollTop = y;
  if (el === document.activeElement) showCaret(el);
}
// Where the line being written stands on the screen, [top, bottom]: a textarea does not say, so a hidden copy of its text
// is measured (and set right by the field's own height, so that the last line is always exact)
function caretLine(el) {
  const r = el.getBoundingClientRect();
  if (el.tagName !== 'TEXTAREA') return [r.top, r.bottom];
  const cs = getComputedStyle(el), m = document.createElement('div'), mark = document.createElement('span'), n = el.selectionEnd;
  for (const k of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontFeatureSettings', 'lineHeight', 'letterSpacing', 'wordSpacing', 'textTransform', 'textWrap', 'wordBreak', 'tabSize',
    'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft']) if (cs[k]) m.style[k] = cs[k];
  Object.assign(m.style, { position: 'fixed', top: '0', left: '0', visibility: 'hidden', pointerEvents: 'none', boxSizing: 'border-box', width: el.clientWidth + 'px', whiteSpace: 'pre-wrap', overflowWrap: 'break-word' });
  m.append(el.value.slice(0, n), mark, el.value.slice(n) + '\u200b');
  document.body.append(m);
  const y = r.top - el.scrollTop + mark.offsetTop * (el.scrollHeight / (m.offsetHeight || 1)), line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
  m.remove();
  return [y, y + line];
}
// In a sheet, and in the Journal's box on its page, the line being written stays in sight, above the keyboard and the bar that floats over it (the
// scroll-padding of what scrolls): Safari leaves it hidden when the field grows under it (Levin, 21 Dec 2026: "it doesn't show me the
// text where I'm writing"). It scrolls only when the line is out of sight, and never while he only reads
function showCaret(el) {
  let box = el.parentElement;
  while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
  const page = !box?.closest('.sheet');  // (the page itself scrolls)
  if (page) box = document.scrollingElement;
  const b = page ? { top: 0, bottom: innerHeight } : box.getBoundingClientRect(), vv = window.visualViewport;
  let [top, foot] = caretLine(el);
  // a field with a height of its own (a long new card) scrolls inside itself first
  if (el.scrollHeight > el.clientHeight + 1) {
    const r = el.getBoundingClientRect(), d = Math.ceil(foot > r.bottom ? foot - r.bottom : top < r.top ? top - r.top : 0);
    if (d) { el.scrollTop += d; top -= d; foot -= d; }
  }
  const low = Math.min(b.bottom, vv ? vv.offsetTop + vv.height : innerHeight) - (parseFloat(getComputedStyle(box).scrollPaddingBottom) || 0);
  if (foot > low) box.scrollTop += Math.ceil(foot - low) + 4;
  else if (top < b.top) box.scrollTop -= Math.ceil(b.top - top) + 4;
}
// A task followed through every change of its file while a sheet is open on it: renamed here or on another device, taken back
// by Undo, given its video's name, pushed down by lines that came in above, beside another task of the same name. It is known
// by its line, compared with the file as it was last seen. Looked up by its name alone, it was no longer found, and what was
// typed was lost without a word, or went to the other task (22 Dec 2026). get(): the task as it stands now; null once it is gone
function followTask(path, item, known = null) {
  const flat = (t) => { const all = []; const walk = (xs) => { for (const x of xs) { if (x.kind !== 'md') all.push(x); walk(x.children || []); } }; walk(md.parseList(t)); return all; };
  // another name on the same line is the same task only if the two have words in common (else the line now holds another task)
  const words = (s) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || []);
  const alike = (a, b) => { const x = words(a), y = words(b), n = [...x].filter((q) => y.has(q)).length; return n > 0 && n === Math.min(x.size, y.size); };
  let seen = vault.read(path) || '', f = known || md.findItem(seen, item);
  const names = new Set([item.text]);
  return {
    get() {
      const now = vault.read(path) || '';
      if (now === seen) return f;
      if (f) {
        const all = flat(now), before = flat(seen), old = before.find((x) => x.line === f.line) || f, to = (n) => lineAfter(seen, now, n);
        const pairs = md.pairUp(seen, now, before.filter((x) => x.text === old.text), all.filter((x) => x.text === old.text)), others = new Set(pairs.values());
        f = md.twinLeft(seen, now, before, pairs, old);
        if (!f) {  // no task of its name is left for it: another name on its line
          const at = to(old.line), here = at.line === null ? all.filter((x) => x.line >= at.from && x.line < at.from + at.count && x.indent === old.indent && !others.has(x)) : [];
          const near = here.filter((x) => alike(x.text, old.text)); f = here.find((x) => names.has(x.text)) || (near.length === 1 ? near[0] : null);
        }
        if (f) names.add(f.text);
      }
      seen = now;
      return f;
    },
    // just renamed here: the task now standing on this line
    at(line) { seen = vault.read(path) || ''; f = flat(seen).find((x) => x.line === line) || null; if (f) names.add(f.text); },
  };
}
const taskGone = () => toast('This task is no longer in the list', null, 4000);
const PIC_LINE = /^!\[\[[^\]]+\]\]$/;
function openTaskSheet(path, item, adding = false) {  // (adding: the cursor stands in the field for a new sub-task)
  const task = followTask(path, item), get = task.get;
  if (!get()) return taskGone();
  $('.sheet-back')?.remove();
  let focusAdd = adding, flush = null, later = 0, rows = [];
  // (each sub-task's row follows its own sub-task through every change, one by one: several changes at once cannot always be told apart)
  const told = () => rows.forEach((k) => k.get());
  // (sub-tasks ticked quickly one after the other: the sheet is drawn again once the last of them has fallen away)
  const busy = () => { const a = document.activeElement; return (!focusAdd && body.contains(a) && a.matches('textarea, input, [contenteditable]')) || !!$('button:active', body); };
  const again = (wait = false) => { clearTimeout(later); if (!leaving && !(wait && busy())) draw(); else later = setTimeout(() => { if (back.isConnected) again(true); }, 30); };
  // change the task in its file; `redraw` false while typing (redrawing would take the cursor away)
  const op = (fn, { redraw = true, wait = false } = {}) => {
    told(); if (!get()) gone(); else update(path, (t) => { const f = get(); return f ? fn(t, f) : t; }); told();
    if (redraw) again(wait);
  };
  const close = () => back.remove();
  // leaving the sheet keeps everything typed: the open field is saved by its blur, and a sub-task still in its field is added
  // (typed for a task that another device has taken away: the words become a card in the Filer; `unsaved` = fields not yet written)
  const unsaved = new Set(), wrote = new Set(); let lost = false;  // (wrote: the details as they stood before each change made in this sheet, to know an Undo by)
  const gone = () => { if (!lost) taskGone(); };
  const keepLost = () => {
    const q = (c) => $(c, body)?.value.trim() || '', t = q('.ts-title'), rest = [...(unsaved.has('details') ? q('.ts-notes').split('\n') : []), q('.ts-add')].map((l) => l.trim()).filter(Boolean);
    if (get() || !(unsaved.size || q('.ts-add'))) return false;
    lost = true; unsaved.clear(); const a = $('.ts-add', body); if (a) a.value = '';
    update(INBOX, (x) => md.insertBlock(x, [`- [ ] ${(t || item.text).replace(/\s*\n\s*/g, ' ')}`, ...rest.map((l) => '\t' + l)], { top: true }));
    toast('This task is no longer in the list. What you typed is a card in the Filer', null, 5000); return true;
  };
  const keepTyped = () => {
    clearTimeout(tTimer); clearTimeout(nTimer); if (!get() && keepLost()) { document.activeElement?.blur?.(); return; }
    const add = $('.ts-add', back), v = add?.value.trim();
    document.activeElement?.blur?.();
    if (v) add.value = '';
    if (v) op((t, g) => md.addItem(t, v, { parent: g }));
  };
  const leave = () => { keepTyped(); close(); };
  const body = h('div', {});
  let tTimer, nTimer, weekOpen = null;
  const draw = () => {
    flush?.();  // what was typed in the last moment is written first, and a sub-task not yet sent stays in its field
    const unsent = $('.ts-add', body)?.value || '', f = get(); if (!f) { keepLost(); close(); return; }
    // Week: the seven days from tomorrow, by name, as on the flame (Levin, 11 Nov 2026)
    const now = new Date(), today = iso(now), nextWeek = [1, 2, 3, 4, 5, 6, 7].map((n) => iso(addDays(now, n)));
    if (weekOpen === null) weekOpen = nextWeek.includes(f.due);
    const chip = (label, on, fn, extra = {}) => h('button', { type: 'button', class: 'chip' + (on ? ' on' : ''), 'aria-pressed': String(on), onclick: fn, ...extra }, label);
    const titleEl = h('textarea', { class: 'ts-title', rows: 1, enterkeyhint: 'done', 'aria-label': 'Task', spellcheck: true,
      oninput: (e) => { unsaved.add('title'); grow(e.target); clearTimeout(tTimer); tTimer = setTimeout(() => saveTitle(e.target.value), 600); },
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } },
      onblur: (e) => { clearTimeout(tTimer); saveTitle(e.target.value); } });
    titleEl.value = f.text; let saved = f.text; const mine = new Set([saved]);
    const saveTitle = (v) => {
      v = v.replace(/\s*\n\s*/g, ' ').trim();
      if (!v || v === saved) { if (get()) unsaved.delete('title'); return; }  // (the same words twice, by the timer and then by leaving the field, are written once)
      const was = get(); let shown = saved; saved = v; if (!was) return gone(); unsaved.delete('title');
      // a video link got its name in the file while the field still shows the bare link: the name stays
      for (const [named, url] of was.text.matchAll(/\[[^\]]*\]\((https?:[^)\s]+)\)/g)) if (!`${shown}\n${v}`.includes(`](${url})`)) { v = v.replace(url, () => named); shown = shown.replace(url, () => named); }
      // renamed on another device meanwhile (not by this field, and not taken back by Undo): both changes are kept, word by word
      const col = (q) => q.split(' ').join('\n');
      const both = was.text !== shown && !mine.has(was.text); if (both) v = merge3(col(shown), col(v), col(was.text)).split('\n').join(' ');
      if (v === was.text) return;
      // a day, a time or a repeat typed as its mark (📅 2027-01-05) becomes the task's own, instead of standing there twice
      // (a time belongs to a day: without one it stays in the text)
      const typed = md.parseItemLine('- [ ] ' + v), day = typed && (typed.due || was.due);
      const marks = typed && (typed.due || (typed.repeat && (day || !typed.time)) || (typed.time && day));
      const fields = marks ? { ...(typed.due ? { due: typed.due } : {}), ...(day && typed.time ? { time: typed.time } : {}), ...(typed.repeat ? { repeat: typed.repeat } : {}) } : null;
      if (marks && !typed.text.trim()) return;
      // (a repeat typed with a time and no day stays in the text: the old repeat goes, or the two would stand side by side)
      told(); update(path, (t) => { const u = md.setItemText(!marks && typed?.repeat ? md.setItemFields(t, was.line, { repeat: null }) : t, was.line, marks ? typed.text : v); return marks ? md.setItemFields(u, was.line, fields) : u; });
      task.at(was.line); told(); mine.add(saved); if (!both && get()) mine.add(get().text);
    };
    const notesEl = h('textarea', { class: 'ts-notes', rows: 1, placeholder: 'Details', 'aria-label': 'Details', enterkeyhint: 'done',
      onkeydown: sendOnEnter((e) => e.target.blur()),
      oninput: (e) => { unsaved.add('details'); grow(e.target); clearTimeout(nTimer); nTimer = setTimeout(() => { if (!asItems(e.target.value)) saveNotes(e.target.value); }, 600); },
      onblur: (e) => { clearTimeout(nTimer); saveNotes(e.target.value, true); } });
    // pictures under the item (a note line that is only ![[file]]) show as pictures, with × and + Picture, not as text
    // (Levin, 17 Nov 2026: every list editable, NFTs first)
    const isPic = (n) => PIC_LINE.test(n.text.trim());
    const picsOf = (g) => g.notes.filter(isPic).map((n) => n.text.trim());
    const textOf = (g) => g.notes.filter((n) => !isPic(n)).map((n) => n.text).join('\n');
    notesEl.value = textOf(f); let savedNotes = notesEl.value.trim(), undoneThen = undone; const own = new Set();
    // (only what was typed here is written: a field merely entered and left does not put back what another device changed)
    const asItems = (v) => v.split('\n').some((l) => md.parseItemLine(l.trim()));
    const lines = (q) => q.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
    // (a "- " line of the field that already stands below as a sub-task)
    const stands = (g, v) => v.split('\n').some((l) => { const i = md.parseItemLine(l.trim()); return i && g.children.some((c) => c.text === i.text); });
    const saveNotes = (v, left = false) => { const g = get(), now = g && lines(textOf(g));
      if (v.trim() === savedNotes) { if (g) unsaved.delete('details'); if (!(left && g && undone !== undoneThen && wrote.has(now) && now !== lines(v) && !stands(g, v))) return; own.add(now); }
      undoneThen = undone;
      const shown = lines(savedNotes); savedNotes = v.trim(); own.add(shown); wrote.add(shown); if (get()) unsaved.delete('details');
      op((t, x) => { const there = lines(textOf(x)); return md.setItemNotes(t, x, [...picsOf(x), own.has(there) ? v : merge3(shown, lines(v), there)].join('\n')); }, { redraw: false }); if (asItems(v)) setTimeout(() => { if (back.isConnected) again(true); }, 250); };
    const setPics = (fn) => op((t, x) => md.setItemNotes(t, x, [...fn(picsOf(x)), textOf(x)].join('\n')));
    const picker = h('input', { type: 'file', accept: 'image/*', multiple: true, style: 'display:none', onchange: async (ev) => {
      const names = [];
      try {
        for (const file of ev.target.files) {
          const ext = (file.name.match(/\.(\w+)$/)?.[1] || file.type.split('/')[1] || 'jpg').toLowerCase().replace('jpeg', 'jpg');
          const name = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, '0')).join('') + '.' + ext;
          await vault.write(`attachments/${name}`, file);
          names.push(name);
        }
      } catch (err) { toast('The picture could not be saved.'); }
      ev.target.value = '';
      if (names.length) setPics((ps) => [...ps, ...names.map((n) => `![[${n}]]`)]);
    } });
    const picRow = h('div', { class: 'ts-pics' },
      picsOf(f).map((pl) => h('span', { class: 'ts-pic' }, h('span', { html: renderInline(vault, pl) }),
        h('button', { type: 'button', class: 'ts-pic-x', 'aria-label': 'Remove picture', onclick: () => setPics((ps) => ps.filter((x) => x !== pl)) }, '×'))),
      h('button', { type: 'button', class: 'chip', onclick: () => picker.click() }, '+ Picture'), picker);
    const kids = f.children.filter((c) => c.kind !== 'md'); rows = [];
    const addEl = h('input', { class: 'ts-add', placeholder: 'Add sub-task', enterkeyhint: 'done', 'aria-label': 'Add sub-task',
      onkeydown: (e) => { if (e.key !== 'Enter') return; e.preventDefault(); const v = e.target.value.trim(); if (!v) return; focusAdd = true; e.target.value = ''; op((t, g) => md.addItem(t, v, { parent: g })); } });
    addEl.value = unsent;
    flush = () => { clearTimeout(tTimer); clearTimeout(nTimer); saveTitle(titleEl.value); saveNotes(notesEl.value); };
    body.replaceChildren(h('div', {},
      titleEl, notesEl, picRow,
      // only details and sub-tasks (Levin, 13 Nov 2026: no date row; days are set through File into or the flame)
      h('div', { class: 'ts-subs' },
        kids.map((c) => { const kid = followTask(path, c, c); rows.push(kid); let name = c.text; const row = h('div', { class: 'ts-sub' + (c.checked ? ' done' : '') },
          c.checkbox && checkbox(c.checked, () => op((t) => { const g = kid.get(); return g ? md.toggleItem(t, g.line) : t; }, { wait: !c.checked }), true),
          editableText(c.text, (v) => { if (v === name) return; name = v; const was = v && kid.get(), cut = !v && kid.get(), rest = cut ? rows.filter((k) => k !== kid).map((k) => [k, k.get()?.line]) : []; op((t) => { const g = kid.get(); return !g ? t : v ? md.setItemText(t, g.line, v) : md.deleteItem(t, g); }, { redraw: false }); if (was) { kid.at(was.line); name = kid.get()?.text ?? name; } for (const [k, l] of rest) if (l != null) k.at(l > cut.line ? l - (cut.end - cut.line) : l); if (!v) row.style.visibility = 'hidden'; setTimeout(() => { if (!v && !$('button:active', body)) row.remove(); if (back.isConnected) again(true); }, 250); return name; }, 'item-text', true)); return row; }),
        addEl),
      // three buttons only (Levin, 8 Dec 2026: "We dont need the five leftmost arrows. We only need the filing arrow, the
      // delete arrow, and the back arrow"): Delete small on the left; File into as large as the back button and beside it
      // on the right, under the right thumb (Levin, the same day: "so I can use it with my right hand"). Moving and making
      // a sub-task are done by dragging the task, or from its menu (right-click on the Mac)
      h('div', { class: 'ts-bar' },
        h('button', { type: 'button', class: 'ts-btn danger', 'aria-label': 'Delete', title: 'Delete', onclick: () => { document.activeElement?.blur?.(); const g = get(); close(); if (!g) return taskGone(); withUndo('Deleted', [path], () => update(path, (t) => { const x = get(); return x ? md.deleteItem(t, x) : t; })); } }, '⌫'),
        h('button', { type: 'button', class: 'send ts-file', 'aria-label': 'File into another list', title: 'File into…', onclick: () => { keepTyped(); const g = get(); close(); if (g) openMoveSheet(path, g); else gone(); } },
          h('span', { class: 'pg-icon', 'aria-hidden': 'true', html: pix(ICONS.file) })),
        // back: leaves the task as it is, without ticking it and without a tap beside the sheet (little room beside it with
        // the keyboard up) (Levin, 9 Nov 2026); what was typed is saved
        // one button (Levin, 15 Nov 2026): what was typed is kept, a sub-task not yet sent too, and you are back at the list;
        // the sheet never ticks the task off
        h('button', { type: 'button', class: 'send', 'aria-label': 'Save and go back', title: 'Save and go back', onclick: () => leave() },
          h('span', { class: 'pg-icon', 'aria-hidden': 'true', html: pix(ICONS.enter) })))));
    hydrateImages(vault, picRow);
    requestAnimationFrame(() => { grow(titleEl); grow(notesEl); if (focusAdd) { focusAdd = false; addEl.focus(); } });
  };
  const back = h('div', { class: 'sheet-back', onclick: (e) => { if (e.target === back) leave(); } },
    h('div', { class: 'sheet task-sheet', role: 'dialog', 'aria-label': 'Task details' }, body));
  draw();
  document.body.append(back);
  // the app is left with the sheet open (the phone may close it for good): what was typed is written at once
  const away = () => { if (!back.isConnected) document.removeEventListener('visibilitychange', away); else if (document.hidden) flush?.(); };
  document.addEventListener('visibilitychange', away);
}

// lists you filed into lately come first in "File into"
function noteRecent(p) { ui.recent = [p, ...(ui.recent || []).filter((x) => x !== p)].slice(0, 4); saveUi(); }

// ---------- undo: every swipe and move can be taken back for a few seconds ----------
let toastTimer = null;
// with an undo: just the Undo button (the change itself is on screen); without: a short note that goes quickly
// `where`: after a move, a short line above Undo says where it went, and fades after two seconds (Levin, 8 Nov 2026)
function toast(text, undo, ms = undo ? 4000 : 1400, where = null) {
  $('.toast')?.remove(); $('.toast-where')?.remove();
  if (where) { const w = h('div', { class: 'toast-where', role: 'status' }, where); document.body.append(w); setTimeout(() => w.remove(), 2500); }
  const el = undo
    ? h('div', { class: 'toast toast-only-undo', role: 'status', 'aria-live': 'polite' },
      h('button', { class: 'toast-undo', 'aria-label': `Undo: ${text}`, onclick: () => { undo(); el.remove(); } }, 'Undo'))
    : h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' }, h('span', {}, text));
  document.body.append(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), ms);
}
// run `fn` as one step of the undo history, and offer to take it back at once
function withUndo(text, paths, fn) {
  steps.push({ at: Date.now(), files: new Map(), held: true });
  try { fn(); } finally { if (steps.at(-1)) steps.at(-1).held = false; }
  // a move says where it went: "Filed in Shopping", "In This week, tomorrow", "Moved to Tuesday"
  toast(text, undoLast, undefined, /^(Filed in|Moved to|Today$|Tomorrow$)/.test(text) ? (/^(Today|Tomorrow)$/.test(text) ? `Moved to ${text.toLowerCase()}` : text) : null);
}

// ---------- the undo history (Levin, 8 Nov 2026: a back button that turns things back more than once) ----------
// every change made here (ticking, writing, moving, filing, deleting) is a step; ↶ (in ≡ on the phone, Cmd+Z on the
// Mac) takes back the last one, again and again. Changes arriving from other devices meanwhile are kept (3-way merge).
const steps = [];
let undoing = false, undone = 0;
for (const [name, after] of [['write', (p, c) => c], ['remove', () => null]]) {
  const orig = vault[name].bind(vault);
  vault[name] = async (path, content) => {
    const before = vault.exists(path) ? vault.read(path) : null, next = after(path, content);
    if (!undoing && !(content instanceof Blob) && before !== next && !/^(attachments|System)\//.test(path)) {
      let step = steps.at(-1);
      if (!step || (!step.held && Date.now() - step.at > 700)) steps.push(step = { at: Date.now(), files: new Map() });
      const f = step.files.get(path);
      step.files.set(path, { before: f ? f.before : before, after: next });
      if (steps.length > 40) steps.shift();
    }
    return orig(path, content);
  };
}
async function undoLast() {
  const step = steps.pop();
  if (!step) return toast('Nothing to undo');
  undone++; undoing = true;
  try {
    for (const [path, { before, after }] of [...step.files].reverse()) {
      const now = vault.exists(path) ? vault.read(path) : null;
      if (before == null) { if (now != null) await vault.remove(path); continue; }  // it was made in this step
      await vault.write(path, now == null || now === after || after == null ? before : merge3(after, now, before));
    }
  } finally { undoing = false; }
  const names = [...new Set([...step.files.keys()].map(title))];
  toast(`Undone · ${names.slice(0, 2).join(', ')}${names.length > 2 ? ' …' : ''}`);
  renderSide(); renderTabbar();
}

// ---------- pull down at the top of a page to sync now ----------
(() => {
  let y0 = null, x0 = 0, pull = 0;
  const bar = () => $('.pull') || document.body.appendChild(h('div', { class: 'pull', 'aria-hidden': 'true' }, h('span', { class: 'menu-flame' })));
  document.addEventListener('touchstart', (e) => {
    if (scrollY > 0 || document.body.classList.contains('drawer-open') || $('.sheet-back') || e.target.closest?.('textarea, input, .pad-canvas') || e.target.closest?.('.sort-card')?.scrollTop > 0) { y0 = null; return; }
    y0 = e.touches[0].clientY; x0 = e.touches[0].clientX; pull = 0;
  }, { passive: true });
  document.addEventListener('touchcancel', () => { if (y0 === null) return; y0 = null; pull = 0; const b = $('.pull'); if (b) { b.classList.remove('ready'); b.style.transform = ''; } });
  document.addEventListener('touchmove', (e) => {
    if (y0 === null) return;
    const dy = e.touches[0].clientY - y0, dx = Math.abs(e.touches[0].clientX - x0);
    if (dy <= 0 || dx > dy) { pull = 0; bar().style.transform = ''; return; }
    pull = dy;
    bar().style.transform = `translate(-50%, ${Math.min(dy * 0.5, 64)}px)`;
    bar().classList.toggle('ready', dy > 90);
  }, { passive: true });
  document.addEventListener('touchend', async () => {
    if (y0 === null) return;
    y0 = null;
    const b = bar();
    if (pull > 90) {
      b.classList.add('busy'); b.style.transform = 'translate(-50%, 40px)';
      await vault.sync();
      const st = vault.status.state;
      toast(st === 'synced' ? 'Up to date' : st === 'offline' ? 'Offline: changes wait on this device' : `Sync problem: ${vault.status.error || 'unknown'}`, null, st === 'synced' ? 900 : st === 'error' ? 6000 : 3000);
    }
    b.classList.remove('busy', 'ready'); b.style.transform = '';
  });
})();

// ---------- keyboard on the Mac: N new card, T today, W this week, L lab, [ sidebar, Esc close ----------
addEventListener('keydown', (e) => {
  // Cmd+T (Ctrl+T) writes something down, from anywhere in the app, even while typing
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 't' && vault.backend) { e.preventDefault(); if (!$('.sheet.qa')) openQuickAdd(); else $('.qa-text')?.focus(); return; }
  // Cmd+F (Ctrl+F) opens Mother Flame's own search, not the browser's; Cmd+N (Ctrl+N) starts a new note (Levin, 18 Nov 2026)
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') { e.preventDefault(); if (isMobile()) openDrawer(); openSearch(); return; }
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n' && vault.backend) { e.preventDefault(); newFile('Notes'); return; }
  // Cmd+Z takes back the last change, again and again (in a text field the field's own undo applies)
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z' && vault.backend && !e.target.closest?.('input, textarea, [contenteditable]:not([contenteditable="false"])')) { e.preventDefault(); undoLast(); return; }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'Escape' && drag) { e.preventDefault(); endDrag(true); return; }  // a task in the air goes back to its place
  // Escape leaves a sheet the way a tap beside it does: what was typed is saved or kept, never lost
  if (e.key === 'Escape') { closeDrawer(); const b = $('.sheet-back'); if (b) { document.activeElement?.blur?.(); b.click(); b.isConnected && b.remove(); } return; }
  if (e.target.closest('input, textarea, select, [contenteditable]')) return;
  const go = { n: '#/', t: '#/day', w: fileHref(THISWEEK), l: '#/lab' }[e.key.toLowerCase()];
  if (e.key.toLowerCase() === 'n') { e.preventDefault(); openQuickAdd(); return; }
  if (go) { e.preventDefault(); location.hash = go; }
});

// ---------- drag and drop in the sidebar: reorder, into folders, between Planner and Lists ----------
let dragPath = null;
async function setMeta(path, kv) {
  let t = vault.read(path) || '';
  const data = md.splitFrontmatter(t).data;
  for (const [k, v] of Object.entries(kv)) if (v !== null || k in data) t = md.setFrontmatterKey(t, k, v);
  await vault.write(path, t);
}
// put `path` where a target is: its section (moving the file if needed), area and folder, then in order before `before`
async function placeFile(path, { sectionName, planner = false, folder = null, before = null, group = null }) {
  let p = path;
  if (sectionName && section(p) !== sectionName) {
    const to = `${sectionName}/${p.split('/').pop()}`;
    try { await vault.rename(p, to); } catch (e) { alert(e.message); return; }
    p = to;
  }
  await setMeta(p, { area: planner ? 'planner' : null, folder });
  if (group) {
    const list = group.filter((x) => x !== path && x !== p);
    const i = before ? list.indexOf(before) : -1;
    list.splice(i < 0 ? list.length : i, 0, p);
    for (const [k, q] of list.entries()) if (Number(md.splitFrontmatter(vault.read(q) || '').data.order) !== k + 1) await setMeta(q, { order: k + 1 });
  }
  if (route().view === 'file' && route().path === path && p !== path) location.hash = fileHref(p);
}
function dropZone(el, onDrop) {
  el.addEventListener('dragover', (e) => { if (!dragPath) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; el.classList.add('drop-over'); });
  el.addEventListener('dragleave', () => el.classList.remove('drop-over'));
  el.addEventListener('drop', (e) => { e.preventDefault(); el.classList.remove('drop-over'); const p = dragPath; dragPath = null; if (p) onDrop(p); });
  return el;
}

function renameFile(path) {
  const name = prompt('Rename', title(path)); if (!name?.trim() || name.trim() === title(path)) return;
  update(path, (t) => {
    const fm = md.splitFrontmatter(t);
    const head = t.startsWith('---\n') ? t.slice(4, t.indexOf('\n---', 3)) : '';
    const lines = head.split('\n').filter((l) => l.trim() && !/^title:/.test(l));
    return `---\n${[...lines, `title: ${name.trim()}`].join('\n')}\n---\n` + t.slice(fm.bodyStart).replace(/^\n?/, '\n');
  });
}
// a folder is a label in its files' frontmatter: renaming it changes that label in each of them (sub-folders too)
function renameFolder(label) {
  const name = prompt('Rename folder', label.split('/').pop()); if (!name?.trim() || name.trim() === label.split('/').pop()) return;
  const to = [...label.split('/').slice(0, -1), name.trim().replace(/\//g, '-')].join('/');
  for (const f of vault.list()) {
    if (!/\.md$/i.test(f.path)) continue;
    const cur = md.splitFrontmatter(f.content || '').data.folder;
    if (cur && (cur === label || cur.startsWith(label + '/'))) update(f.path, (t) => t.replace(/^folder: .*$/m, `folder: ${to}${cur.slice(label.length)}`));
  }
  const order = folderOrder(); if (order.includes(label)) vault.write(FOLDERS, '---\ntype: order\n---\n' + order.map((x) => `- ${x === label ? to : x}`).join('\n') + '\n');
}
// a list's ticked items, gone (from the bottom, re-reading after each so nested ones stay in step)
function clearCompleted(path) {
  update(path, (t) => {
    const lastDone = (nodes) => nodes.reduce((hit, n) => (n.kind === 'item' && lastDone(n.children || [])) || (n.kind === 'item' && n.checkbox && n.checked ? n : null) || hit, null);
    let x = t, it; while ((it = lastDone(md.parseList(x)))) x = md.deleteItem(x, it); return x;
  });
}
// "Clear completed" where the ticked items come from several lists (Today's one Completed, a day's done items in Week)
function clearItems(items) {
  const paths = [...new Set(items.map((x) => x.path))];
  if (!items.length || !confirm(`Delete ${items.length} completed?`)) return;
  withUndo('Cleared', paths, () => { for (const x of [...items].sort((a, b) => b.line - a.line)) update(x.path, (t) => { const f = md.findItem(t, x); return f && f.checked ? md.deleteItem(t, f) : t; }); });
}
const copyText = (text, what = 'Copied') => navigator.clipboard?.writeText(text).then(() => toast(what), () => toast('Couldn’t copy'));
// put a list or note into a folder (its `folder:` label), picked from the folders of its tab, or a new one
function openFolderSheet(path) {
  $('.sheet-back')?.remove();
  const tabOf = (p) => (area(p) === 'lists' ? 'lists' : 'collections');
  const labels = [...new Set(vault.list().map((f) => f.path).filter((p) => /\.md$/i.test(p) && tabOf(p) === tabOf(path) && !['planner', 'lab', 'hidden'].includes(area(p)))
    .map((p) => md.splitFrontmatter(vault.read(p) || '').data.folder).filter(Boolean))].sort();
  const cur = md.splitFrontmatter(vault.read(path) || '').data.folder || null;
  const put = (folder) => { close(); update(path, (t) => md.setFrontmatterKey(t, 'folder', folder)); toast(folder ? `In ${folder.replace(/\//g, ' › ')}` : 'In no folder'); };
  const close = () => back.remove();
  const back = h('div', { class: 'sheet-back', onclick: (e) => { if (e.target === back) close(); } },
    h('div', { class: 'sheet', role: 'dialog', 'aria-label': 'Move to folder' },
      h('div', { class: 'sheet-head' }, h('span', { class: 'label' }, title(path)), h('button', { class: 'quiet', 'aria-label': 'Close', onclick: close }, '×')),
      labels.map((l) => h('button', { class: 'sheet-item' + (l === cur ? ' on' : ''), style: l.includes('/') ? `padding-left:${(l.split('/').length - 1) * 18}px` : null, onclick: () => put(l) }, l.split('/').pop())),
      h('button', { class: 'sheet-item', onclick: () => { const n = prompt('New folder'); if (n?.trim()) put(n.trim()); } }, '+ New folder'),
      cur && h('button', { class: 'sheet-item', onclick: () => put(null) }, 'No folder')));
  document.body.append(back);
}

// a folder into another folder, or to the top: its label changes in every file inside
function relabelFolder(label, to) {
  for (const f of vault.list()) {
    if (!/\.md$/i.test(f.path)) continue;
    const cur = md.splitFrontmatter(f.content || '').data.folder;
    if (cur && (cur === label || cur.startsWith(label + '/'))) update(f.path, (t) => t.replace(/^folder: .*$/m, `folder: ${to}${cur.slice(label.length)}`));
  }
}
function openFolderMoveSheet(label, tab) {
  $('.sheet-back')?.remove();
  const tabOf = (p) => (area(p) === 'lists' ? 'lists' : 'collections');
  const labels = [...new Set(vault.list().map((f) => f.path).filter((p) => /\.md$/i.test(p) && tabOf(p) === tab && !['planner', 'lab', 'hidden'].includes(area(p)))
    .map((p) => md.splitFrontmatter(vault.read(p) || '').data.folder).filter(Boolean)
    .flatMap((l) => l.split('/').map((_, i, a) => a.slice(0, i + 1).join('/'))))].filter((l) => l !== label && !l.startsWith(label + '/')).sort();
  const name = label.split('/').pop(), parent = label.includes('/') ? label.slice(0, label.lastIndexOf('/')) : null;
  const put = (into) => { close(); const to = into ? `${into}/${name}` : name; if (to !== label) relabelFolder(label, to); toast(into ? `In ${into.replace(/\//g, ' › ')}` : 'At the top'); };
  const close = () => back.remove();
  const back = h('div', { class: 'sheet-back', onclick: (e) => { if (e.target === back) close(); } },
    h('div', { class: 'sheet', role: 'dialog', 'aria-label': 'Move folder' },
      h('div', { class: 'sheet-head' }, h('span', { class: 'label' }, name), h('button', { class: 'quiet', 'aria-label': 'Close', onclick: close }, '×')),
      parent && h('button', { class: 'sheet-item', onclick: () => put(null) }, 'To the top'),
      labels.filter((l) => l !== parent).map((l) => h('button', { class: 'sheet-item', style: l.includes('/') ? `padding-left:${(l.split('/').length - 1) * 18}px` : null, onclick: () => put(l) }, l.split('/').pop()))));
  document.body.append(back);
}

// the phone: holding a page, list or folder opens the same menu as a right-click on the Mac.
// Not an entry (Levin, 8 Nov 2026): holding an entry lifts it to move it; its options are behind ···
(() => {
  let timer = null, x0 = 0, y0 = 0, fired = false;
  const target = (el) => el.closest?.('#side .nav-item, #side .folder-head, .pages .pg-page, .person-link');
  document.addEventListener('touchstart', (e) => {
    clearTimeout(timer); fired = false;
    const el = isMobile() && target(e.target); if (!el || e.target.closest('input, textarea, select, .check, [contenteditable="true"]:focus')) return;
    const t = e.touches[0]; x0 = t.clientX; y0 = t.clientY;
    timer = setTimeout(() => { fired = true; navigator.vibrate?.(10); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x0, clientY: y0 })); }, 500);
  }, { passive: true });
  document.addEventListener('touchmove', (e) => { const t = e.touches[0]; if (Math.abs(t.clientX - x0) > 10 || Math.abs(t.clientY - y0) > 10) clearTimeout(timer); }, { passive: true });
  document.addEventListener('touchend', () => clearTimeout(timer));
  document.addEventListener('click', (e) => { if (fired) { fired = false; e.preventDefault(); e.stopPropagation(); } }, true);  // the hold isn't a tap
})();

// what closes the menu below, on the Mac: a press beside it. (Safari says no 'click' when the words under it change to their raw text as
// the cursor comes in: the menu stayed open over them)
document.addEventListener('mousedown', (e) => { if (!isMobile() && !e.target.closest?.('.ctx-menu')) $('.ctx-menu')?.remove(); }, true);
// (Ctrl+click: Safari says 'click' as well when the button comes up. That closed the menu at once, or followed the link under it)
document.addEventListener('click', (e) => { if (e.ctrlKey && !e.button && $('.ctx-menu')) { e.preventDefault(); e.stopPropagation(); } }, true);
// right-click (Mac): a small menu at the pointer
function contextMenu(e, items) {
  if (!items.filter(Boolean).length) return;
  e.preventDefault();
  $('.ctx-menu')?.remove();
  const menu = h('div', { class: 'ctx-menu', role: 'menu' }, items.filter(Boolean).map(([label, fn, cls]) => h('button', { class: 'ctx-item ' + (cls || ''), role: 'menuitem', onclick: () => { menu.remove(); fn(); } }, label)));
  document.body.append(menu);
  const w = menu.offsetWidth, ht = menu.offsetHeight;
  Object.assign(menu.style, { left: Math.min(e.clientX, innerWidth - w - 8) + 'px', top: Math.min(e.clientY, innerHeight - ht - 8) + 'px' });
  setTimeout(() => { addEventListener('click', () => menu.remove(), { once: true }); addEventListener('contextmenu', () => menu.remove(), { once: true, capture: true }); }, 0);
}

function fileLink(path, active, group = null) {
  const el = h('a', { class: 'nav-item' + (path === active ? ' active' : ''), href: fileHref(path), draggable: 'true', 'data-path': path },
    h('span', { class: 'nav-name' }, title(path)), h('span', { class: 'nav-badge' }, badge(path)));
  el.addEventListener('dragstart', (e) => { dragPath = path; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', title(path)); el.classList.add('dragging'); });
  el.addEventListener('dragend', () => { dragPath = null; el.classList.remove('dragging'); });
  el.addEventListener('contextmenu', (e) => {
    const type = md.fileType(path, vault.read(path) || ''), done = type === 'list' && md.parseList(vault.read(path) || '').some((x) => x.kind === 'item' && x.checked);
    const core = [THISWEEK, TASKS, SHOP].includes(path);  // the planner's own lists: not moved or deleted from here
    contextMenu(e, [
      type === 'list' && ['Add a task here', () => { location.hash = fileHref(path); setTimeout(() => openQuickAdd(), 50); }],
      ['Rename', () => renameFile(path)],
      area(path) !== 'planner' && ['Move to folder…', () => openFolderSheet(path)],
      type === 'list' && !core && [area(path) === 'planner' ? 'Move to Lists' : 'Move to Planner', () => setArea(path, area(path) === 'planner' ? 'lists' : 'planner')],
      type === 'list' && ['Sort one by one', () => { location.hash = `#/sort/${encodeURIComponent(path)}`; }],
      done && ['Clear completed', () => { if (confirm(`Clear the ticked items in “${title(path)}”?`)) withUndo('Cleared', [path], () => clearCompleted(path)); }],
      ['Copy as text', () => copyText((vault.read(path) || '').slice(md.splitFrontmatter(vault.read(path) || '').bodyStart).trim(), 'Copied as text')],
      barToggle(barKey(path)),
      !core && ['Delete', async () => { if (!confirm(`Delete “${title(path)}”? It stays in the repository history.`)) return; await vault.remove(path); if (route().path === path) location.hash = '#/'; }, 'danger'],
    ]);
  });
  // dropped on another item: join its place (Planner or Lists, its folder) just above it
  return dropZone(el, (p) => p !== path && placeFile(p, { sectionName: section(path), planner: area(path) === 'planner',
    folder: md.splitFrontmatter(vault.read(path) || '').data.folder || null, before: path, group }));
}

// `label` is set for folders made from `folder:` labels (nested with "/", e.g. "To get/Watch List")
const FOLDERS = 'System/Folders.md';  // the panel's folder order, one name per line ("- Academia"); dragging a folder changes it
const folderOrder = () => (vault.read(FOLDERS) || '').split('\n').map((l) => l.match(/^- (.+)$/)?.[1]?.trim()).filter(Boolean);
const sortFolders = (names) => { const o = folderOrder(); return [...names].sort((a, b) => ((o.indexOf(a) + 1 || 1e4) - (o.indexOf(b) + 1 || 1e4)) || a.localeCompare(b)); };
function moveFolder(name, before, all) {
  const order = sortFolders(all).filter((x) => x !== name);
  order.splice(before && order.includes(before) ? order.indexOf(before) : order.length, 0, name);
  const rest = folderOrder().filter((x) => !order.includes(x));
  vault.write(FOLDERS, '---\ntype: order\n---\n' + [...order, ...rest].map((x) => `- ${x}`).join('\n') + '\n');
}
let dragFolder = null;
let folderUpAt = 0;
// a folder opened by hand closes again by itself (Levin, 20 Nov 2026: "they are currently open indefinitely"): once he
// has been on a note in it and goes elsewhere, or after 10 minutes if he opened it and went to no note in it
const FOLDER_KEEP = 10 * 60 * 1000, beenInside = new Set();
function folderBlock(name, node, active, prefix, depth, label = null, siblings = null) {
  const key = prefix + name;
  // the folder of the open list opens by itself, but closes when Levin closes it, while he stays on that list (10 Nov 2026)
  const inside = active && (active.startsWith(key + '/') || node.files.includes(active));
  // a folder he keeps open ("Keep open" in its menu) stays open and never closes by itself; a click still closes and
  // opens it, and that is remembered (Levin, 17 Dec 2026: "the option for some folders to be 'pinned' ... such that they
  // stay open in the future and don't autoclose like the rest"). Kept per device, like the rest of `ui`.
  const kept = !!ui.keepOpen?.[key];
  if (kept) { /* no closing by itself */ }
  else if (inside) { beenInside.add(key); if (ui.open[key] === true) { delete ui.open[key]; saveUi(); } }  // (open anyway while inside)
  else if (ui.open[key] === true && (beenInside.has(key) || Date.now() - (ui.openAt?.[key] || 0) > FOLDER_KEEP)) {
    delete ui.open[key]; beenInside.delete(key); saveUi();
  }
  const open = kept ? ui.keepOpen[key] !== 'shut' : ui.open[key] === true || (inside && !(ui.open[key] === false && ui.shutOn?.[key] === active));
  const files = [...node.files].sort(byOrder);
  const count = files.length + Object.keys(node.dirs).length;
  const toggle = () => { if (kept) { ui.keepOpen[key] = open ? 'shut' : true; saveUi(); renderSide(); return; } ui.open[key] = !open; (ui.shutOn ||= {})[key] = open ? active : null; (ui.openAt ||= {})[key] = Date.now(); if (!inside) beenInside.delete(key); saveUi(); renderSide(); };
  const head = h('div', { class: 'folder' },
    h('button', { class: 'folder-head' + (open ? ' open' : '') + (kept ? ' kept' : ''), 'aria-expanded': String(open), style: depth ? `margin-left:${depth * 14}px; width:calc(100% - ${depth * 14}px)` : null,
      onclick: () => { if (Date.now() - folderUpAt > 500) toggle(); } },  // (on the Mac a top folder toggles on mouseup, below)
      h('span', { class: 'caret' }, open ? '–' : '+'), h('span', { class: 'nav-name' }, name),
      (() => { const all = (n) => [...n.files, ...Object.values(n.dirs).flatMap(all)], f = all(node).reduce((k, p) => k + freshCount(p), 0);
        return f ? h('i', { class: 'nav-new', 'aria-label': `${f} new` }, String(f)) : h('span', { class: 'nav-badge' }, count); })()),
    open && h('div', { class: 'folder-body', style: depth ? `margin-left:${depth * 14}px` : null },
      sortFolders(Object.keys(node.dirs)).map((d) => folderBlock(d, node.dirs[d], active, key + '/', label ? depth + 1 : 0, label && `${label}/${d}`)),
      files.map((p) => fileLink(p, active, files))));
  // a labelled folder: dropping a list on its heading files it there (Collections keep the note's own section)
  if (label) dropZone(head.firstChild, (p) => placeFile(p, { sectionName: prefix.startsWith('Collections') ? null : prefix.split('/')[0], folder: label, group: files }));
  if (label) head.firstChild.addEventListener('contextmenu', (e) => contextMenu(e, [
    ['Rename', () => renameFolder(label)],
    [kept ? 'Stop keeping open' : 'Keep open', () => { ui.keepOpen ||= {}; if (kept) delete ui.keepOpen[key]; else { ui.keepOpen[key] = true; delete ui.open[key]; } saveUi(); renderSide(); }],
    ['Move to…', () => openFolderMoveSheet(label, prefix.startsWith('Lists') ? 'lists' : 'collections')],
    prefix.startsWith('Lists') && ['New list here', async () => {
      const n = prompt('New list'); if (!n?.trim()) return;
      const p = `Lists/${n.trim().replace(/[\\/:]/g, '-')}.md`;
      try { await vault.create(p, `---\nfolder: ${label}\n---\n`); location.hash = fileHref(p); } catch (err) { alert(err.message); }
    }],
    !depth && siblings && ['Move to the top', () => moveFolder(name, sortFolders(siblings)[0], siblings)],
  ]));
  // a top-level folder can be dragged up or down with the mouse to reorder them (Safari won't drag a button natively)
  if (label && !depth && siblings && !isMobile()) {
    const b = head.firstChild;
    b.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const y0 = e.clientY; let ghost = null, line = null, before;
      const heads = () => [...document.querySelectorAll('#side .folder-head[data-top]')].filter((x) => x.dataset.top !== name);  // survives a redraw
      const move = (ev) => {
        if (!ghost && Math.abs(ev.clientY - y0) < 6) return;
        if (!ghost) {
          const r = b.getBoundingClientRect();
          ghost = b.cloneNode(true); ghost.classList.add('drag-ghost'); Object.assign(ghost.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px' });
          line = h('div', { class: 'drop-line' }); document.body.append(ghost, line); document.body.classList.add('dragging'); b.classList.add('drag-src-head');
        }
        ghost.style.transform = `translateY(${ev.clientY - y0}px)`;
        const hs = heads(), next = hs.find((x) => { const r = x.getBoundingClientRect(); return r.top + r.height / 2 > ev.clientY; });
        before = next?.dataset.top || null;
        const ref = (next || hs[hs.length - 1])?.getBoundingClientRect();
        if (ref) Object.assign(line.style, { top: (next ? ref.top : ref.bottom) - 1 + 'px', left: ref.left + 'px', width: ref.width + 'px' });
      };
      const up = (ev) => {
        removeEventListener('mousemove', move); removeEventListener('mouseup', up);
        // not dragged: a click. Toggled here, since Safari dropped the click on these (Levin, 10 Nov 2026: the Mac
        // couldn't close a folder); the click that may follow is then ignored
        if (!ghost) { if (b.contains(ev.target)) { folderUpAt = Date.now(); toggle(); } return; }
        ghost.remove(); line.remove(); document.body.classList.remove('dragging'); b.classList.remove('drag-src-head');
        b.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopImmediatePropagation(); }, { capture: true, once: true });  // a drag isn't a click
        if (before !== name) moveFolder(name, before, siblings);
      };
      addEventListener('mousemove', move); addEventListener('mouseup', up);
    });
    b.dataset.top = name;
  }
  return head;
}

// the app icon's 10×10 flame, drawn in ink with a grey core
const flameMark = () => h('span', { class: 'flame', html: `<svg viewBox="0 0 10 10" shape-rendering="crispEdges" width="100%" height="100%"><path fill="var(--ink)" d="M4 1h1v1h-1zM5 1h1v1h-1zM4 2h1v1h-1zM5 2h1v1h-1zM4 3h1v1h-1zM5 3h1v1h-1zM6 3h1v1h-1zM8 3h1v1h-1zM2 4h1v1h-1zM3 4h1v1h-1zM4 4h1v1h-1zM6 4h1v1h-1zM7 4h1v1h-1zM8 4h1v1h-1zM2 5h1v1h-1zM3 5h1v1h-1zM6 5h1v1h-1zM7 5h1v1h-1zM8 5h1v1h-1zM1 6h1v1h-1zM2 6h1v1h-1zM7 6h1v1h-1zM8 6h1v1h-1zM2 7h1v1h-1zM7 7h1v1h-1zM8 7h1v1h-1zM2 8h1v1h-1zM3 8h1v1h-1zM6 8h1v1h-1zM7 8h1v1h-1zM3 9h1v1h-1zM4 9h1v1h-1zM5 9h1v1h-1zM6 9h1v1h-1z"/><path fill="var(--faint)" d="M5 4h1v1h-1zM4 5h1v1h-1zM5 5h1v1h-1zM3 6h1v1h-1zM4 6h1v1h-1zM5 6h1v1h-1zM6 6h1v1h-1zM3 7h1v1h-1zM4 7h1v1h-1zM5 7h1v1h-1zM6 7h1v1h-1zM4 8h1v1h-1zM5 8h1v1h-1z"/></svg>` });

// two tabs (Levin, 8 Nov 2026): Planner (the pages and every list, in folders) and Collections (notes and trackers, to look at)
const TABS = [['planner', 'Planner'], ['collections', 'Collections']];
// switching tabs; `dir` slides the new one in from that side (a swipe on the phone)
function showTab(k, dir = 0) {
  ui.tab = k; saveUi(); renderSide();
  const nav = $('#side .nav');
  if (nav) nav.scrollTop = 0;
  if (dir && nav) { nav.classList.add(dir > 0 ? 'from-right' : 'from-left'); nav.addEventListener('animationend', () => nav.classList.remove('from-right', 'from-left'), { once: true }); }
}

// the planner's pages in Levin's order: the sidebar's top on the Mac, the row you swipe through on the phone
const PAGES = () => [
  // the Lab is home: the Filer's cards are in it, so its number is theirs (new questions show in red)
  { key: 'lab', label: 'Lab', href: '#/', on: (r) => r.view === 'today', count: () => md.parseList(vault.read(INBOX) || '').filter((s) => s.kind === 'item' && !s.checked).length || '' },
  { key: 'recent', label: 'Recent', href: '#/recent', on: (r) => r.view === 'recent', count: () => '' },
  { key: 'day', label: 'Today', href: '#/day', on: (r) => r.view === 'day', count: () => dueItems().filter((x) => x.due <= iso(new Date())).length || '' },
  { key: 'week', label: 'Week', href: fileHref(THISWEEK), on: (r) => r.view === 'file' && r.path === THISWEEK, count: () => '' },
  { key: 'todo', label: 'General', href: fileHref(TASKS), on: (r) => r.view === 'file' && r.path === TASKS, count: () => md.countOpen(vault.read(TASKS) || '') || '' },
  { key: 'shopping', label: 'Shopping', href: fileHref('Lists/Shopping.md'), on: (r) => r.view === 'file' && r.path === 'Lists/Shopping.md', count: () => md.countOpen(vault.read('Lists/Shopping.md') || '') || '' },
];

// a search hit opens its page at the very entry it was found in (Levin, 11 Nov 2026): the place the word appears in the
// page (after its title) comes into the middle of the screen and its line lights up for a moment. Since 7 Dec 2026 each
// line a word is found in has its own result, and it opens the page at that very line, found by its text; a ticked one
// opens Completed first (Levin: "The search function is not working properly (see items)": General showed only its
// first "items", in a long task, so the task ITEMS could not be reached). `pendingFind` is the word, or
// { q, ctx: the line's text, done: whether it is ticked, nth: which of several identical lines }
let pendingFind = '';
const hitsAll = new Set();  // the pages whose every line is shown for this word ("N more" tapped)
const normText = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function jumpToFound(retry = false) {
  const p = pendingFind; pendingFind = '';
  const { q, ctx = '', done, nth = 0 } = typeof p === 'string' ? { q: p } : p || {};
  const page = $('#main .page') || $('#main');
  if (!q || !page) return;
  // the page's lines: a task's text, its description, a paragraph, a row; their own text, without what hangs under them
  // (a table's line is its row: the line found is the whole row, so a cell alone would never match it)
  const LINE = '.item-text, .notes, .usual-item, li, tr, p, h1, h2, h3, h4, h5, h6, .blk, .item-row';
  // (a web address drawn as its words counts as the address: the line was found by it)
  const said = (n) => n.parentElement.closest('a.short-link')?.title || n.nodeValue;
  const own = (el) => { let s = ''; const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); for (let n; (n = w.nextNode());) { const sub = n.parentElement.closest('ul, ol, .item'); if (!sub || sub === el || !el.contains(sub)) s += said(n) + ' '; } return s; };
  const lines = new Set();
  const walk = document.createTreeWalker(page, NodeFilter.SHOW_TEXT, { acceptNode: (n) => n.parentElement.closest('.page-head, script, style') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
  for (let n; (n = walk.nextNode());) lines.add(n.parentElement.closest(LINE) || n.parentElement);
  const c = normText(ctx);
  const score = (el) => { if (!c) return 0; const t = normText(own(el)); return t === c ? 3 : t.includes(c) ? 2 : 0; };
  // the lines with the word; and, by its text, the line it was found in, when the word is only in a link's address
  let found = [...lines].filter((el) => own(el).toLowerCase().includes(q) || score(el) >= 2);
  found = found.filter((el) => !found.some((o) => o !== el && el.contains(o)));  // the innermost line, not the row around it
  // pages drawn their own way (Dauerzahlungen, the numbered collections) show a line's parts apart: then the smallest
  // block around the word that holds nearly all the line's words (not a neighbour that shares only the amount)
  const words = c ? [...new Set(c.split(' ').filter((w) => w.length > 1))] : [];
  const all = (el) => { let s = ''; const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); for (let n; (n = w.nextNode());) s += said(n) + ' '; return s; };  // (parts apart: "Claude" "CHF 200")
  const holds = (el) => { const t = ' ' + normText(all(el)) + ' '; return words.filter((w) => t.includes(' ' + w + ' ')).length >= words.length * 0.8; };
  const around = (el) => { for (let a = el; a && a !== page && a.textContent.length <= Math.max(600, ctx.length * 4); a = a.parentElement) if (holds(a)) return a; return null; };
  // the text first; then a ticked line in Completed, an open one outside it (a task ticked once and kept as a usual item)
  const ticked = (el) => !!el.closest('.completed, .item.done');
  const ranked = found.map((el) => { const s = score(el); const a = s < 2 && words.length ? around(el) : null; return a ? { el: a, s: 1, size: a.textContent.length } : { el, s, size: 0 }; })
    .map((x) => ({ ...x, r: x.s * 2 + (done == null || ticked(x.el) === done ? 1 : 0) }));
  const best = Math.max(0, ...ranked.map((x) => x.r));
  // not on the page as it stands: a ticked task waits in Completed, so open it and look again
  const closed = [...page.querySelectorAll('.completed-head')].find((b) => !b.textContent.includes('·'));
  if (!retry && closed && (done || (c && (!found.length || best < 4)))) { closed.click(); pendingFind = p; setTimeout(() => jumpToFound(true), 30); return; }
  if (!found.length) return;
  const top = ranked.filter((x) => x.r === best);
  const line = (best >= 4 ? top[Math.min(nth, top.length - 1)] : top.reduce((x, y) => (y.size < x.size ? y : x))).el;
  for (let d = line.closest('details:not([open])'); d; d = d.parentElement?.closest('details:not([open])')) d.open = true;
  const block = line.closest('.item-row, .usual-item, .blk, li, tr, p, h1, h2, h3, h4, h5, h6') || line;
  block.scrollIntoView({ block: 'center' });
  block.classList.remove('found-flash'); void block.offsetWidth; block.classList.add('found-flash');
  setTimeout(() => block.classList.remove('found-flash'), 2400);
}
function renderSide() { try { renderSideNow(); sideAgain(); } catch (err) { console.error(err); } }
function renderSideNow() {
  if (!vault.backend) { $('#side').replaceChildren(h('div', { class: 'brand' }, h('a', { href: '#/' }, APP_NAME))); return; }
  const r = route();
  const active = r.view === 'file' ? r.path : null;
  const side = $('#side');
  const q = query.trim().toLowerCase();
  let nav, tabs = null;
  const tab = ui.tab === 'collections' ? 'collections' : 'planner';
  // the phone: ≡ stays where it was in the bar (tap it again to close), the tabs right beside it, close together
  // (always built, also while a word is searched: then they are only hidden, and are there again when the search ends)
  tabs = TABS.map(([k, name]) =>
    // drop a note on Planner to make it a list there; hovering a tab while dragging opens it
    k === 'collections' ? h('button', { class: 'tab' + (tab === k ? ' active' : ''), role: 'tab', 'aria-selected': String(tab === k), onclick: () => showTab(k) }, name,
        (() => { const f = freshIn('collections'); return f ? h('i', { class: 'nav-new tab-new', 'aria-label': `${f} new` }, String(f)) : null; })())
      : dropZone(h('button', { class: 'tab' + (tab === k ? ' active' : ''), role: 'tab', 'aria-selected': String(tab === k), onclick: () => showTab(k) }, name,
        (() => { const f = freshIn('planner'); return f ? h('i', { class: 'nav-new tab-new', 'aria-label': `${f} new` }, String(f)) : null; })()),
        (p) => placeFile(p, { sectionName: 'Lists', planner: false })));
  if (q) {
    // search (Levin, 8 Nov 2026): what is found, in Planner and in Collections; under each, the line it was found in,
    // without its Markdown marks, the word in bold
    // (one step after another: as one pattern with alternatives, "## " and "1. " were never taken off, 7 Dec 2026)
    const clean = (l) => l.replace(/^\s+/, '').replace(/^>\s*/, '').replace(/^#{1,6}\s+/, '').replace(/^(?:[-*+]|\d+[.)])\s+/, '').replace(/^\[[ xX]\]\s+/, '')
      .replace(/\s*(📅|⏰|🔁|✅)\s*\S+/gu, '')
      .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, a, b) => b || a).replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1').replace(/\*\*|__|`|^\s*\|\s*|\s*\|\s*$/g, '').replace(/\s*\|\s*/g, ' · ')
      .replace(/(?<!\\)\*/g, '').replace(/\\([\\`*_{}[\]()#+\-.!>|~])/g, '$1').trim();  // *italics* and escapes like "24\." too
    // the line around the word, from the start of a word, the word in bold
    const snip = (c) => {
      const i = c.toLowerCase().indexOf(q);
      if (i < 0) return [c];
      const from = i > 34 ? c.lastIndexOf(' ', i - 20) + 1 : 0;
      return [(from ? '…' : '') + c.slice(from, i), h('b', {}, c.slice(i, i + q.length)), c.slice(i + q.length)];
    };
    const hits = vault.list().filter((f) => /\.md$/i.test(f.path) && !['System', 'Backups'].includes(section(f.path)) && area(f.path) !== 'hidden').map((f) => {
      const t = f.content || '', body = t.slice(md.splitFrontmatter(t).bodyStart);
      const inTitle = title(f.path).toLowerCase().includes(q);
      // every line the word is in (7 Dec 2026). Only the lines found are kept here, as they stand: a line is cleaned
      // when its row is drawn, and which of several identical lines it is, is counted when it is tapped (18 Dec 2026:
      // one letter is in nearly every line, and cleaning them all at each key made typing on the phone stutter)
      const low = body.toLowerCase(), lines = [];
      if (low.includes(q)) { const ls = body.split('\n'), lls = low.split('\n'); for (let i = 0; i < ls.length; i++) if ((lls.length === ls.length ? lls[i] : ls[i].toLowerCase()).includes(q)) lines.push(ls[i]); }
      if (!inTitle && !lines.length) return null;
      return { path: f.path, inTitle, lines, tab: area(f.path) === 'collections' && f.path !== INBOX ? 'collections' : 'planner' };
    }).filter(Boolean).sort((a, b) => b.inTitle - a.inTitle).slice(0, 80);
    // every line found is a row of its own, the line in full-size type and its page's name small underneath (Levin,
    // 7 Dec 2026, the third of three mockups: "the actual content of the search should be the primary focus"); a page
    // found by its name has a row of its own too; four lines a page, "N more" shows the rest
    const isDone = (l) => /^\s*(?:[-*+]|\d+[.)])\s+\[[xX]\]/.test(l), sameKey = (l) => (isDone(l) ? 'x ' : '') + normText(clean(l));
    const entry = (x, i) => { const l = x.lines[i], c = clean(l); return { i, c, done: isDone(l), raw: c ? '' : l.trim() }; };  // a line that is only a picture or a link's address shows as it stands
    const nthOf = (x, i) => { const k = sameKey(x.lines[i]); let n = 0; for (let j = 0; j < i; j++) if (sameKey(x.lines[j]) === k) n++; return n; };
    const group = (tab, name) => {
      const xs = hits.filter((x) => x.tab === tab);
      return xs.length > 0 && h('div', { class: 'section' }, h('div', { class: 'label' }, h('span', {}, `${name} · ${xs.length}`)),
        xs.map((x) => {
          const on = x.path === active ? ' active' : '', key = q + '\n' + x.path, page = title(x.path);
          const shown = (hitsAll.has(key) ? x.lines : x.lines.slice(0, 4)).map((_, i) => entry(x, i)), more = x.lines.length - shown.length;
          // a line opens the page at that line; the page's own row opens it at the top
          const go = (ln) => (e) => { pendingFind = ln ? { q, ctx: ln.c, done: ln.done, nth: nthOf(x, ln.i) } : ''; if (x.path === active) { e.preventDefault(); closeDrawer(); if (ln) setTimeout(jumpToFound, 60); else scrollTo(0, 0); } };
          const row = (ln, text, where) => h('a', { class: 'nav-item hit' + on, href: fileHref(x.path), onclick: go(ln) },
            h('span', { class: 'hit-line' }, ln?.done && h('i', { class: 'hit-tick' }), snip(text)), h('span', { class: 'hit-where' }, where));
          return [
            x.inTitle && row(null, page, 'page'),
            shown.map((ln) => row(ln, ln.c || ln.raw, page)),
            more > 0 && h('button', { class: 'nav-item hit hit-all' + on, onmousedown: (e) => e.preventDefault(), onclick: () => { hitsAll.add(key); renderSide(); } }, h('span', { class: 'hit-where' }, `${more} more in ${page}`)),
          ];
        }));
    };
    nav = h('nav', { class: 'nav' }, group('planner', 'Planner'), group('collections', 'Collections'), !hits.length && h('p', { class: 'empty-note' }, 'Nothing found.'));
  } else {
    const t = tree();
    const open = (md.parseList(vault.read(INBOX) || '')).filter((s) => s.kind === 'item' && !s.checked).length;
    const others = Object.keys(t.dirs).filter((d) => !SECTIONS.includes(d)).sort((a, b) => (a === 'Archive') - (b === 'Archive') || a.localeCompare(b));
    const planner = vault.list().map((f) => f.path).filter((p) => /\.md$/i.test(p) && ![INBOX, TELL_SMO, DAILIES].includes(p) && !HIDDEN.includes(section(p)) && area(p) === 'planner').sort(byOrder);
    const kept = (files) => [...files].filter((p) => p !== PEOPLE && !['planner', 'lab', 'hidden'].includes(area(p))).sort(byOrder);  // People sits under the Lab
    const plannerLoose = [], plannerGroups = {};
    for (const p of planner) { const g = md.splitFrontmatter(vault.read(p) || '').data.folder; g ? (plannerGroups[g] ||= []).push(p) : plannerLoose.push(p); }
    const sectionBlock = (s, files = t.dirs[s]?.files || [], prefix = s + '/~') => h('div', { class: 'section' },
        // `folder:` in a file's frontmatter groups it in the sidebar; the file itself stays put (other tools read it by path)
        (() => {
          const loose = [], labelled = {};
          for (const p of kept(files)) {
            const f = md.splitFrontmatter(vault.read(p) || '').data.folder;
            if (!f) { loose.push(p); continue; }
            const [top, ...sub] = f.split('/').map((x) => x.trim());
            let node = labelled[top] ||= { files: [], dirs: {} };
            for (const d of sub) node = node.dirs[d] ||= { files: [], dirs: {} };
            node.files.push(p);
          }
          return [
            sortFolders(Object.keys(labelled)).map((f) => folderBlock(f, labelled[f], active, prefix, 0, f, Object.keys(labelled))),
            loose.map((p) => fileLink(p, active, loose)),
          ];
        })(),
        prefix === s + '/~' && Object.keys(t.dirs[s]?.dirs || {}).sort().map((d) => folderBlock(d, t.dirs[s].dirs[d], active, s + '/', 0)));
    nav = h('nav', { class: 'nav' }, tab === 'planner' ? [
      // Levin's order (8 Nov 2026): Lab (bold, with the Filer), Recent; Today, This week, General To-Do, Shopping; then the
      // list folders. On the phone only the pages not already in the quick bar, so ≡ is mostly the folders
      (() => {
        const off = (key) => !isMobile() || !barKeys().includes(key);
        const top = PAGES().filter((pg) => pg.key === 'lab' && off(pg.key)).map((pg) => h('a', { class: 'nav-item' + (pg.key === 'lab' ? ' today' : '') + (pg.on(r) ? ' active' : ''), href: pg.href, oncontextmenu: (e) => pageMenu(e, pg.key) },
          h('span', { class: 'nav-name' }, pg.label),
          h('span', { class: 'nav-badge' }, pg.count())));
        // one block with Today, Week, General and Shopping (Levin, 11 Nov 2026)
        const off2 = (key) => !isMobile() || !barKeys().includes(key), loose = plannerLoose.filter((p) => off2(barKey(p)));
        const day = PAGES().find((pg) => pg.key === 'day');
        const rows = [
          ...top,
          off2('day') && h('a', { class: 'nav-item' + (day.on(r) ? ' active' : ''), href: day.href, 'data-path': 'today', oncontextmenu: (e) => todayMenu(e) }, h('span', { class: 'nav-name' }, day.label), h('span', { class: 'nav-badge' }, day.count())),
          ...loose.map((p) => fileLink(p, active, loose)),
          ...Object.entries(plannerGroups).map(([g, files]) => h('div', { class: 'section' }, h('div', { class: 'label' }, h('span', {}, g)), files.map((p) => fileLink(p, active, files)))),
        ].filter(Boolean);
        return rows.length > 0 && h('div', { class: 'section' }, rows);
      })(),
      // then every list, in its folders (what was the Lists tab)
      sectionBlock('Lists'), newRow([['Lists', 'New list']]),
    ] : [
      // Collections: notes and trackers in one set of folders (Sauna Log sits in Logs with the other logs)
      sectionBlock('Collections', SECTIONS.filter((s) => s !== 'Lists').flatMap((s) => t.dirs[s]?.files || []), 'Collections/~'),
      t.files.length > 0 && h('div', { class: 'section' }, h('div', { class: 'label' }, 'Unfiled'), kept(t.files).map((p) => fileLink(p, active))),
      others.map((d) => h('div', { class: 'section' }, h('div', { class: 'label' }, d),
        kept(t.dirs[d].files).map((p) => fileLink(p, active)),
        Object.keys(t.dirs[d].dirs).sort().map((sub) => folderBlock(sub, t.dirs[d].dirs[sub], active, d + '/', 0)))),
      newRow(SECTIONS.filter((s) => s !== 'Lists').map((s) => [s, s === 'Trackers' ? 'New tracker' : s === 'Notes' ? 'New note' : `New in ${s}`])),
    ]);
  }

  const st = vault.status;
  const statusText = {
    idle: 'Not synced yet', syncing: st.progress ? `Loading ${st.progress}` : 'Syncing…', local: 'On this device only', offline: 'Offline',
    synced: `Synced ${st.at ? new Date(st.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}`,
    error: 'Sync problem',
  }[st.state] + (st.pending ? ` · ${st.pending} to send` : '');

  const navTop = $('.nav', side)?.scrollTop || 0;
  const hadFocus = document.activeElement === $('.search', side);
  // while he types in the search field, the field itself stays: only the results under it and the sync line change
  // (Levin, 18 Dec 2026: "It doesn't register my letters very smoothly": every key made a new field and focused it,
  // and the iPhone's keyboard lost letters over that). Whatever redraws the sidebar meanwhile (a sync) comes here too
  const oldNav = $('.nav', side), oldStatus = $('.side-foot .status', side);
  if (hadFocus && oldNav && oldStatus) {
    side.classList.toggle('search-open', searchOpen || !!q); side.classList.toggle('has-query', !!q);
    oldNav.replaceWith(nav); nav.scrollTop = navTop;
    oldStatus.className = 'status ' + st.state; oldStatus.textContent = statusText;
    return;
  }
  // search is a magnifier (Levin, 10 Nov 2026): on the Mac in the foot beside undo, on the phone at the bottom right of
  // ≡ under the thumb. Its field is always there, only hidden, so a tap on the magnifier types at once (the iPhone brings
  // up its keyboard only for a field focused inside the tap)
  const mobile = isMobile();
  const searchEl = h('input', { class: 'search', type: 'search', placeholder: 'Search', value: query, autocomplete: 'off', spellcheck: false, enterkeyhint: 'search',
    // the results follow a moment after the last key, so a key never waits for them
    oninput: (e) => { query = e.target.value; clearTimeout(searchTimer); searchTimer = setTimeout(() => { searchTimer = 0; renderSide(); }, 120); },
    onkeydown: (e) => { if (e.key === 'Escape') { e.preventDefault(); closeSearch(); } else if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } },  // Return: the results stay
    onblur: () => { if (searchTimer) { clearTimeout(searchTimer); searchTimer = 0; setTimeout(renderSide, 0); }  // results still to come: now
      setTimeout(() => { if (!query && document.activeElement !== $('#side .search')) closeSearch(); }, 200); } });
  const searchBtn = h('button', { class: 'foot-icon search-btn', 'aria-label': 'Search', title: 'Search (/)', onmousedown: (e) => e.preventDefault(),
    onclick: () => (side.classList.contains('search-open') ? closeSearch() : openSearch()) }, footIcon(ICONS.search));
  const themeBtn = h('button', { class: 'theme-switch foot-icon', 'aria-label': isDark() ? 'Light' : 'Dark', title: isDark() ? 'Light' : 'Dark',
    onclick: () => { setPref(KEYS.theme, isDark() ? 'light' : 'dark'); applyTheme(); render(); } }, footIcon(isDark() ? ICONS.day : ICONS.moon));
  side.classList.toggle('search-open', searchOpen || !!q); side.classList.toggle('has-query', !!q);
  side.replaceChildren(
    h('div', { class: 'brand' }, flameMark(), h('a', { href: '#/' }, APP_NAME)),
    // the Mac: drag the sidebar's right edge to make it wider or narrower (double-click: back to the usual width)
    isMobile() ? '' : h('div', { class: 'side-resize', 'aria-hidden': 'true', title: 'Drag to resize', ondblclick: () => { delete ui.sideWidth; saveUi(); document.documentElement.style.removeProperty('--side'); },
      onmousedown: (e) => {
        if (e.button !== 0) return;
        e.preventDefault(); document.body.classList.add('resizing');
        const mv = (ev) => { ui.sideWidth = Math.round(Math.min(480, Math.max(200, ev.clientX))); document.documentElement.style.setProperty('--side', `${ui.sideWidth}px`); };
        const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); document.body.classList.remove('resizing'); saveUi(); };
        addEventListener('mousemove', mv); addEventListener('mouseup', up);
      } }),
    // the phone: ≡ stays where it is in the bar (tap it again to close), the tabs beside it, the magnifier on the right
    // (while searching, the field takes the tabs' place); the Mac: the tabs and, at the end of their row, dark mode
    // (Levin, 10 Nov 2026; none while searching)
    mobile ? h('div', { class: 'tabs', role: 'tablist' }, h('button', { class: 'tab-menu', 'aria-label': 'Close', onclick: closeDrawer }, h('span', { class: 'menu-lines', 'aria-hidden': 'true' })),
      tabs || '', searchEl, searchBtn)
      : h('div', { class: 'tabs', role: 'tablist' }, tabs, themeBtn),
    nav,
    h('footer', { class: 'side-foot' },
      // a tap on "Sync problem" says why (the phone shows no hover text), then tries again
      h('button', { class: 'status ' + st.state, title: st.error || '', onclick: () => { if (st.state === 'error' && st.error) toast(`Sync problem: ${st.error}`, null, 6000); vault.sync(); } }, statusText),
      mobile ? '' : searchEl,
      // small symbols, not words (Levin, 9 Nov 2026): the phone undo, dark, settings; the Mac search, undo, settings, its
      // dark mode up by the tabs (10 Nov)
      h('span', { class: 'foot-links' },
        mobile ? '' : searchBtn,
        h('button', { class: 'foot-icon', 'aria-label': 'Undo the last change', title: 'Undo (Cmd+Z)', onclick: () => undoLast() }, footIcon(ICONS.undo)),
        mobile ? themeBtn : '',
        h('a', { href: '#/settings', class: 'foot-icon' + (r.view === 'settings' ? ' active' : ''), 'aria-label': 'Settings', title: 'Settings' }, footIcon(ICONS.gear)))));
  const newNav = $('.nav', side); if (newNav) newNav.scrollTop = navTop;
  if (hadFocus) { const s = $('.search', side); s.focus(); s.setSelectionRange(s.value.length, s.value.length); }
}
function openSearch() {
  const side = $('#side'), s = side && $('.search', side); if (!s) return;
  searchOpen = true; side.classList.add('search-open');
  s.focus(); s.setSelectionRange(s.value.length, s.value.length);
}
function closeSearch() {
  searchOpen = false;
  clearTimeout(searchTimer); searchTimer = 0;
  if (query) { query = ''; $('#side .search')?.blur(); renderSide(); return; }
  $('#side')?.classList.remove('search-open', 'has-query'); $('#side .search')?.blur();
}

// "+" at the bottom of a tab, as in Google Tasks: one choice makes it at once, several open into a short menu
function newRow(kinds) {
  const open = !!ui.open['new:' + kinds.map((k) => k[0]).join()];
  if (kinds.length === 1) return h('button', { class: 'nav-item new-row', title: kinds[0][1], 'aria-label': kinds[0][1], onclick: () => newFile(kinds[0][0], !!kinds[0][2]) }, '+');
  return h('div', { class: 'new-group' },
    h('button', { class: 'nav-item new-row', 'aria-label': 'New', 'aria-expanded': String(open), onclick: () => { ui.open['new:' + kinds.map((k) => k[0]).join()] = !open; saveUi(); renderSide(); } }, open ? '–' : '+'),
    open && kinds.map(([sec, label, planner]) => h('button', { class: 'nav-item sub', onclick: () => newFile(sec, !!planner) }, h('span', { class: 'nav-name' }, label))));
}

async function newFile(sec, planner = false) {
  const name = prompt(`New ${sec === 'Lists' ? 'list' : sec === 'Trackers' ? 'tracker' : 'note'}`);
  if (!name?.trim()) return;
  const path = `${sec}/${name.trim().replace(/[\\/:]/g, '-')}.md`;
  const body = planner ? '---\narea: planner\n---\n' : sec === 'Trackers' ? '| Date | Note |\n| --- | --- |\n' : '';
  try { await vault.create(path, body); } catch (e) { alert(e.message); return; }
  location.hash = fileHref(path);
}

// ---------- main ----------
// Steady view (Levin, 11 Nov 2026: "on no page should clicking or adding something lead to a strange jump"). A redraw
// soon after a tap or a key in the page keeps the rows around that place where they were on the screen: the rows near
// it are found again by their text, and the page scrolls by how far they moved (the middle value, so a row that went
// elsewhere, such as a ticked task going down to Completed, doesn't pull the view after it).
let touchedAt = 0, touchedEl = null;
for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, (e) => {
  const t = ev === 'keydown' ? document.activeElement : e.target;
  if (t?.closest?.('#main')) { touchedAt = Date.now(); touchedEl = t; }
}, true);
const ROWS = '.item, .usual-item, .usual-find, summary, .day-head, .agenda-head, .blk, h1, h2, h3, .add-item input';
const rowSig = (el) => (el.dataset.keep || '') + '|' + (el.classList[0] || el.tagName) + '|' + el.textContent.replace(/\s+/g, ' ').trim().slice(0, 160);
function steadyMarks() {
  if (Date.now() - touchedAt > 2500 || !touchedEl?.isConnected) return null;
  const rows = [...$('#main').querySelectorAll(ROWS)];
  const at = rows.indexOf(touchedEl.closest(ROWS));
  if (at < 0) return null;
  const count = new Map();
  for (const el of rows) { const k = rowSig(el); count.set(k, (count.get(k) || 0) + 1); }
  return rows.slice(Math.max(0, at - 4), at + 5).map((el) => ({ k: rowSig(el), y: el.getBoundingClientRect().top })).filter((m) => count.get(m.k) === 1);
}
function steadyKeep(marks) {
  if (!marks?.length) return;
  const now = new Map();
  for (const el of $('#main').querySelectorAll(ROWS)) { const k = rowSig(el); now.set(k, now.has(k) ? null : el); }
  const moves = marks.map((m) => now.get(m.k) && now.get(m.k).getBoundingClientRect().top - m.y).filter((d) => typeof d === 'number').sort((a, b) => a - b);
  if (!moves.length) return;
  const d = Math.round(moves[Math.floor((moves.length - 1) / 2)]);
  if (d) { scrollBy(0, d); const m = $('#main'); if (m && m.scrollHeight > m.clientHeight) m.scrollTop += d; }
}
function renderMain() {
  const marks = steadyMarks();
  renderMainRaw();
  steadyKeep(marks);
}
function renderMainRaw() {
  const r = route();
  $('body > .ws-fixed')?.remove();  // Week's day row on the phone (put back by Week itself)
  const main = $('#main');
  document.body.dataset.view = r.view;
  setTimeout(() => { if ($('.pages')) renderPages(); }, 0);
  let view;
  try {  // a page that fails to draw shows a small notice; the bar, ≡ and every other page keep working (8 Nov 2026)
  if (!vault.backend) view = settingsView(true);
  else if (r.view === 'settings') view = settingsView();
  else if (r.view === 'index') view = h('div');
  else if (r.view === 'file') view = fileView(r.path);
  else if (r.view === 'heartbeat') view = heartbeatView();
  else if (r.view === 'day') view = dayView();
  else if (r.view === 'recent') view = recentView();
  else if (r.view === 'person') view = personView(r.name);
  else if (r.view === 'people') view = h('div', { class: 'page people-page' }, pageHead('Lab', 'People'),
    h('div', { class: 'note-tools' }, h('a', { class: 'edit-btn', href: fileHref(PEOPLE) }, 'Edit')),  // under the title, as on notes (29 Nov 2026)
    h('div', { class: 'list' }, people().map((p) => h('a', { class: 'nav-item person-link', href: `#/people/${encodeURIComponent(p.name)}`,
      oncontextmenu: (e) => contextMenu(e, [['Aliases…', () => editAliases(p.name)], ['Rename', () => { const n = prompt('Name', p.name); if (n?.trim()) setPerson(p.name, n.trim(), p.names.slice(1)); }]]) },
      h('span', { class: 'nav-name' }, p.name), h('span', { class: 'nav-badge' }, p.names.slice(1).join(', '))))),
    h('button', { class: 'nav-item new-row', 'aria-label': 'Add a person', title: 'Add a person', onclick: addPerson }, '+'));
  else if (r.view === 'tag') view = tagView(r.name);
  else if (r.view === 'library') view = libraryView();
  else if (r.view === 'sort') view = sortView(r.path);
  else view = todayView();
  } catch (err) {
    console.error(err);
    view = h('div', { class: 'page' }, pageHead('', 'Not shown'), emptyState('This page could not be shown'), h('p', { class: 'meta page-error' }, String(err?.message || err)));
  }
  // pictures already loaded go over as they are, with their height: without it the new page was short for a moment, and a page
  // of pictures redrawn just after a touch stood at its top (22 Dec 2026)
  const have = new Map();
  for (const i of main.querySelectorAll('img[data-vault-src]')) if (i.complete && i.naturalWidth) have.set(i.dataset.vaultSrc, [...(have.get(i.dataset.vaultSrc) || []), i]);
  main.replaceChildren(view);
  // (it takes over the new page's words: its link goes back into the file when its paragraph is edited)
  if (have.size) for (const n of view.querySelectorAll('img[data-vault-src]')) { const o = have.get(n.dataset.vaultSrc)?.find((x) => x.className === n.className && x.getAttribute('style') === n.getAttribute('style')); if (o) { have.set(n.dataset.vaultSrc, have.get(n.dataset.vaultSrc).filter((x) => x !== o)); o.alt = n.alt; if (n.dataset.md) o.dataset.md = n.dataset.md; else delete o.dataset.md; n.replaceWith(o); } }
  // Completed is never inside a card: it is the last thing on the page, below its ··· (Levin, 8 Nov 2026); on a page shorter
  // than the screen it sits at the screen's bottom edge (10 Nov 2026, in the CSS)
  const pg = main.querySelector(':scope > .page') || main.firstElementChild;
  if (pg) for (const c of main.querySelectorAll('.list > .completed, .week > .completed')) { pg.append(c); c.classList.add('page-done'); }
  shortLinks(main);
  hydrateImages(vault, main);
  setTimeout(stackWideTables, 0);
}

// the phone: a table wider than the screen shows each row as a small card of labels and values, so nothing scrolls sideways
function stackWideTables() {
  if (!isMobile()) return;
  for (const t of document.querySelectorAll('#main table:not(.stack)')) {
    const box = t.closest('.table-wrap') || t.parentElement;
    if (!box || t.scrollWidth <= box.clientWidth + 1) continue;
    const heads = [...(t.querySelector('thead tr') || t.querySelector('tr')).children].map((c) => c.textContent.trim());
    for (const tr of t.querySelectorAll('tr')) [...tr.children].forEach((c, i) => { if (c.tagName === 'TD' && c.colSpan === 1 && heads[i]) c.dataset.label = heads[i]; });
    t.classList.add('stack');
  }
}
addEventListener('resize', () => { clearTimeout(stackWideTables.t); stackWideTables.t = setTimeout(stackWideTables, 200); });

// a page's head: the rule on top, nothing above it (Levin, 8 Nov 2026: the same on every page); under it the title, and
// on its line, at the right, what used to sit above the rule (Edit, a time, the (?))
function pageHead(kicker, heading, meta) {
  return h('header', { class: 'page-head' },
    h('div', { class: 'meta-row' },
      h('button', { class: 'menu-btn', 'aria-label': 'Open the sidebar', onclick: () => openDrawer() }, h('span', { class: 'menu-flame' }), 'Index')),
    h('div', { class: 'title-row' }, heading && h('h1', { class: 'title' }, heading), meta && h('span', { class: 'head-meta' }, meta)));
}

// ---------- voice notes: recorded here, turned into text on GitHub (tools/transcribe.py) ----------
let voice = null; // { blob, ext, url, secs } once recorded
let recording = null; // from the tap on: { asked, page, done, finish }; once the microphone is open also { stream, rec, started, timer, end }
let recNote = '';     // what went wrong with a recording, said where it was made (Levin, 22 Dec 2026: one was lost without a word)
const recSaid = () => h('p', { class: 'rec-note', role: 'status', hidden: !recNote }, recNote);
const sayRec = (t) => { recNote = t; for (const el of document.querySelectorAll('.rec-note')) { el.textContent = t; el.hidden = !t; } };
// ends a recording that still runs and waits until it is there, so ✓ and Add take it along at once
async function stopRecording() {
  const r = recording;
  if (!r) return;
  r.taken = true;  // (whoever asks takes it along: it does not go into the journal by itself)
  if (r.rec) r.end(); else { recording = null; r.finish(); }  // (the microphone was still opening: nothing was said yet)
  await r.done;
}
const voiceChip = (gone) => voice && h('div', { class: 'voice-chip' }, h('audio', { controls: true, src: voice.url }), h('span', { class: 'rec-time' }, clock(voice.secs)),
  gone && h('button', { type: 'button', class: 'quiet', 'aria-label': 'Remove voice note', onclick: () => { URL.revokeObjectURL(voice.url); voice = null; gone(); } }, '×'));
const clock = (n) => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
// a recording or a drawing that is only in memory: the app does not reload itself while one waits
const waiting = () => !!(voice || recording || pad?.box);
async function saveVoice(v, now) {
  const name = `Voice ${stamp(now)}.${v.ext}`;
  await vault.write(`attachments/${name}`, v.blob);
  URL.revokeObjectURL(v.url);
  return `![[${name}]]`;
}
// the drawing and the recording that wait in the field, saved as files: what stands for them in the text
async function captured(now) {
  const out = [];
  if (pad?.box) {
    const blob = await new Promise((ok) => padImage().toBlob(ok, 'image/png')), name = `Sketch ${stamp(now)}.png`;
    await vault.write(`attachments/${name}`, blob);
    out.push(`![[${name}]]`);
  }
  if (voice) { const v = voice; voice = null; out.push(await saveVoice(v, now)); }
  return out;
}

// ---------- live dictation: the phone's own speech recognition writes into the field while you speak ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let live = null, liveFailed = false;  // live: { rec } while listening; liveFailed: not allowed here, so recording instead
const LANGS = { en: 'en-GB', de: 'de-DE' };
function liveButtons(area, redraw) {
  const lang = ui.dictLang === 'de' ? 'de' : 'en';
  return [
    h('button', { type: 'button', class: 'rec' + (live ? ' on live' : ''), 'aria-label': live ? 'Stop' : 'Speak', title: live ? 'Stop' : 'Speak',
      onclick: () => (live ? live.rec.stop() : startLive(area, redraw)) }, live ? h('span', { class: 'live-wave' }) : recIcon()),
    h('button', { type: 'button', class: 'lang-chip', 'aria-label': `Language: ${lang === 'en' ? 'English' : 'German'}`, title: 'Switch language',
      onclick: () => { ui.dictLang = lang === 'en' ? 'de' : 'en'; saveUi(); if (live) { live.rec.stop(); setTimeout(() => startLive(area, redraw), 250); } redraw(); } }, lang.toUpperCase()),
  ];
}
// Dictation knows Mother Flame's words (Levin, 11 Nov 2026). The phone's speech engine can't be taught words, so what it
// hears is corrected: (1) the lines of System/Dictation.md ("heard → meant"); (2) any name in the app (titles, folders,
// People and their other names, Stella's places) that was heard with other spacing, case or apostrophes:
// "Library of O'Hara" → "Library of Ohara", "konto korrent" → "Kontokorrent".
const DICTATION = 'System/Dictation.md';
const squash = (t) => t.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '');
function dictWords() {
  return memoized('dictwords', () => {
    // single words only from names (People, Stella's places); titles and folders count when two words or more, so
    // "shopping" stays a word and "Library of O'Hara" becomes the place
    const names = new Set(['Stella', 'Smo', 'Codex', 'Zotero', 'Egghead', 'Ohara', 'Kontokorrent']), phrases = new Set(['Mother Flame', 'Library of Ohara', 'Punk Records', 'The Museum']);
    for (const f of vault.list()) {
      if (!/\.md$/i.test(f.path) || /^(System|Backups)\//.test(f.path)) continue;
      phrases.add(title(f.path).replace(/[^\p{L}\p{N}\s'’-]/gu, '').trim());
      const folder = md.splitFrontmatter(f.content || '').data.folder; if (folder) folder.split('/').forEach((x) => phrases.add(x.trim()));
    }
    for (const l of (vault.read(PEOPLE) || '').split('\n')) { const m = l.match(/^\s*-\s+(.+)$/); if (m) m[1].split(/[:,]/).forEach((x) => names.add(x.trim())); }
    const keyed = new Map();  // squashed spelling → { term, one: may replace a single word }
    for (const t of phrases) { const k = squash(t); if (k.length >= 3 && /\s/.test(t)) keyed.set(k, { term: t, one: false }); }
    for (const t of names) { const k = squash(t); if (k.length >= 3) keyed.set(k, { term: t, one: true }); }
    const fixes = (vault.read(DICTATION) || '').split('\n').map((l) => l.match(/^\s*[-*]\s+(.+?)\s*(?:→|->)\s*(.+?)\s*$/)).filter(Boolean).map((m) => [m[1], m[2]]);
    return { keyed, fixes };
  });
}
function fixDictation(text) {
  if (!text) return text;
  const { keyed, fixes } = dictWords();
  for (const [heard, meant] of fixes) text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${heard.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'giu'), (m) => (/^\p{Lu}/u.test(m) ? meant[0].toUpperCase() + meant.slice(1) : meant));  // (a capital stays)
  // runs of up to four words whose letters spell a known name
  const words = text.split(/(\s+)/);  // (the spaces kept, at odd places)
  for (let i = 0; i < words.length; i += 2) {
    for (let n = 4; n >= 1; n--) {
      if (i + 2 * n - 1 > words.length) continue;
      const core = words.slice(i, i + 2 * n - 1).join('');
      const lead = core.match(/^[^\p{L}\p{N}]*/u)[0], tail = core.slice(lead.length).match(/[^\p{L}\p{N}]*$/u)[0];
      const hit = keyed.get(squash(core));
      if (!hit || (n === 1 && !hit.one)) continue;
      words.splice(i, 2 * n - 1, lead + hit.term + tail);
      break;
    }
  }
  return words.join('');
}
function startLive(area, redraw) {
  const rec = new SR();
  rec.lang = LANGS[ui.dictLang === 'de' ? 'de' : 'en'];
  rec.continuous = true;
  rec.interimResults = true;
  const base = area.value.replace(/\s+$/, '');
  // the whole transcript so far, rebuilt on every result (the iPhone revises earlier words as you go)
  rec.onresult = (e) => {
    const said = [...e.results].map((r) => r[0].transcript.trim()).filter(Boolean).join(' ');  // (each piece of a pause starts without a space)
    const fixed = fixDictation(said);
    area.value = [base, fixed ? fixed[0].toUpperCase() + fixed.slice(1) : ''].filter(Boolean).join(base && fixed ? ' ' : '');
    area.dispatchEvent(new Event('input'));
  };
  rec.onerror = (e) => {
    if (['not-allowed', 'service-not-allowed', 'audio-capture'].includes(e.error)) {
      liveFailed = true; live = null; redraw(); toast('Recording instead; it becomes text in a minute', null, 3000);
      toggleRecording();
    }
  };
  rec.onend = () => { if (live?.rec === rec) { live = null; redraw(); } };
  try { rec.start(); } catch { liveFailed = true; redraw(); return; }
  live = { rec };
  redraw();
  area.focus({ preventScroll: true });
}
const recIcon = () => h('span', { class: 'rec-dot' });
const stamp = (d) => `${iso(d)} ${[d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join('')}`;
function recordButton() {
  const on = !!recording?.rec && !recording.ending, busy = !!recording && !on;  // busy: the microphone opens, or the last words come in
  return h('button', { type: 'button', class: 'rec' + (on ? ' on' : busy ? ' busy' : ''), 'aria-label': on ? 'Stop recording' : busy ? 'One moment' : 'Speak', title: on ? 'Stop' : 'Speak', onclick: () => toggleRecording() },
    on ? h('span', { class: 'rec-time' }, clock(Math.floor((Date.now() - recording.started) / 1000))) : recIcon());
}
async function toggleRecording() {
  if (recording?.rec) { recording.end(); return; }
  if (recording && Date.now() - recording.asked < 5000) return;  // the microphone is still opening: a second tap does not open it twice
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { sayRec('This browser cannot record.'); return; }
  // on the Journal's page (not in the sheet) a recording goes into the journal the moment it ends
  const r = recording = { asked: Date.now(), page: route().path === JOURNAL, own: route().path === JOURNAL && !window.__sheetRedraw };
  r.done = new Promise((ok) => { r.finish = ok; });
  const failed = (why) => {
    clearInterval(r.timer); r.stream?.getTracks().forEach((t) => t.stop());
    if (recording === r) { recording = null; recNote = why; redrawCapture(); if (!$('.rec-note')) toast(why, null, 6000); }  // (the page was left meanwhile)
    r.finish();
  };
  recNote = '';
  const opening = navigator.mediaDevices.getUserMedia({ audio: true });
  redrawCapture();
  try { r.stream = await opening; }
  catch (e) { failed(e.name === 'NotAllowedError' ? 'Mother Flame was not allowed to use the microphone. Tap again and choose Allow.' : `The microphone did not open (${e.name}). Please try again.`); return; }
  if (recording !== r) { r.stream.getTracks().forEach((t) => t.stop()); return; }  // (given up meanwhile)
  const type = ['audio/mp4', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported(t)) || '', chunks = [];
  let rec, over = false, secs = null;
  const kept = async () => {
    if (over) return;
    over = true;
    secs ??= Math.round((Date.now() - r.started) / 1000);
    const blob = new Blob(chunks, { type: rec.mimeType || type || 'audio/mp4' });
    // (a file of a few bytes is an empty shell: the microphone passed on nothing)
    if (blob.size < 500) { failed(`Nothing was recorded: the microphone passed on no sound (${secs} s). Please try again.`); return; }
    clearInterval(r.timer); r.stream.getTracks().forEach((t) => t.stop());
    if (recording === r) recording = null;
    recNote = '';
    const v = { blob, ext: /mp4/.test(blob.type) ? 'm4a' : 'webm', url: URL.createObjectURL(blob), secs, journal: r.page };
    if (r.own && !r.taken) {
      const now = new Date();
      try { addToJournal(await saveVoice(v, now), now); toast('Added to Journal'); }
      catch (e) { voice = v; recNote = `The recording could not be saved (${e.name}). It waits here: tap Add.`; }
    } else {
      if (voice) URL.revokeObjectURL(voice.url);
      voice = v;
    }
    r.finish();
    redrawCapture();
  };
  try {
    rec = new MediaRecorder(r.stream, type ? { mimeType: type } : {});
    // in pieces, a second each: what was said is there also when the phone cuts the recording short
    rec.ondataavailable = (e) => { if (e.data.size) { chunks.push(e.data); if (recNote) sayRec(''); } };
    rec.onstop = kept;
    // the end at once (a call, the locked screen, a fault); some browsers never report it, so it is not waited for long
    r.cut = () => { try { if (rec.state !== 'inactive') rec.stop(); } catch {} setTimeout(kept, 2500); };
    // the end asked for: Safari can lose what it has not passed on yet when it is stopped (in a short recording that is all of
    // it), so the next piece is waited for first
    r.end = async () => {
      if (r.ending) return;
      r.ending = true; secs = Math.round((Date.now() - r.started) / 1000); redrawCapture();
      const n = chunks.length, till = Date.now() + (n ? 1600 : 4000);
      while (chunks.length === n && !over && Date.now() < till) await new Promise((ok) => setTimeout(ok, 50));
      r.cut();
    };
    rec.onerror = r.cut;
    r.stream.getTracks().forEach((t) => { t.onended = r.cut; });
    rec.start(1000);
  } catch (e) { failed(`The recording did not start (${e.name}). Please try again.`); return; }
  r.started = Date.now(); r.rec = rec;
  r.timer = setInterval(() => {
    const s = Math.floor((Date.now() - r.started) / 1000), el = $('.rec.on .rec-time');
    if (el) el.textContent = clock(s);
    if (s >= 6 && !chunks.length && !recNote) sayRec('No sound is coming from the microphone yet.');
  }, 250);
  redrawCapture();
}
// the phone cuts the microphone off when the app goes to the back: what was said until then is kept
document.addEventListener('visibilitychange', () => { if (document.hidden && isMobile()) recording?.cut?.(); });
// leaving the Journal's page ends its recording too, and keeps it: nothing on the other pages would show that it still runs
addEventListener('hashchange', () => {
  const r = recording;
  if (!r) sayRec('');  // (an old message does not wait on the next page)
  if (!r?.own || route().path === JOURNAL) return;
  if (r.rec) r.end(); else { recording = null; r.finish(); }
});
// item text with its voice notes split off: the text stays editable, the players sit beside it
function textWithVoice(raw, save, cls) {
  const notes = [...raw.matchAll(/!\[\[([^\]]+)\]\]/g)].map((m) => m[1]).filter((n) => AUDIO.test(n));
  if (!notes.length) return editableText(raw, save, cls);
  const embeds = notes.map((n) => `![[${n}]]`);
  const bare = embeds.reduce((t, e) => t.replace(e, ''), raw).replace(/\s{2,}/g, ' ').trim();
  return h('div', { class: 'with-voice' },
    editableText(bare, (v) => save([v, ...embeds].filter(Boolean).join(' ')), cls),
    notes.map((n) => h('audio', { controls: true, preload: 'none', 'data-vault-src': resolveLink(vault, n, []) || `attachments/${n}` })),
    h('div', { class: 'meta' }, 'Transcribing…'));
}

// ---------- drawing: the capture field opens into a pad; the drawing rides along with the next card ----------
let pad = null; // { canvas, box } — kept across redraws so strokes survive
let drawOpen = false;
const penIcon = () => h('span', { html: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/></svg>' });
function redrawCapture() {
  if (window.__sheetRedraw) { window.__sheetRedraw(); return; }
  const v = $('.capture textarea')?.value || '';
  renderMain();
  const f = $('.capture textarea'); if (f && !f.closest('.journal-box')) f.value = v;  // (the journal's box fills itself from its draft)
}

function makePad() {
  const canvas = h('canvas', { class: 'pad-canvas', 'aria-label': 'Drawing' });
  const p = { canvas, box: null, journal: route().path === JOURNAL };
  const ctx = () => canvas.getContext('2d');
  const pt = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const grow = ([x, y]) => { p.box = p.box ? [Math.min(p.box[0], x), Math.min(p.box[1], y), Math.max(p.box[2], x), Math.max(p.box[3], y)] : [x, y, x, y]; };
  let last = null;
  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault(); canvas.setPointerCapture(e.pointerId);
    last = pt(e); grow(last); const c = ctx(); c.beginPath(); c.arc(last[0], last[1], 1.5, 0, 7); c.fill();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!last) return;
    const c = ctx();
    for (const ev of e.getCoalescedEvents?.() || [e]) { const q = pt(ev); c.beginPath(); c.moveTo(...last); c.lineTo(...q); c.stroke(); last = q; grow(q); }
  });
  const up = () => { last = null; };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  return p;
}
// match the bitmap to the canvas's size on screen, keeping what's drawn
function fitPad() {
  if (!pad) return;
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const r = pad.canvas.getBoundingClientRect();
  const w = Math.round(r.width * dpr), hh = Math.round(r.height * dpr);
  if (!w || (pad.canvas.width === w && pad.canvas.height === hh)) return;
  pad.dpr = dpr;
  const old = pad.canvas.width ? Object.assign(document.createElement('canvas'), { width: pad.canvas.width, height: pad.canvas.height }) : null;
  old?.getContext('2d').drawImage(pad.canvas, 0, 0);
  Object.assign(pad.canvas, { width: w, height: hh });
  const c = pad.canvas.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  Object.assign(c, { lineCap: 'round', lineJoin: 'round', lineWidth: 3, strokeStyle: '#111', fillStyle: '#111' });
  if (old) c.drawImage(old, 0, 0, old.width / dpr, old.height / dpr);
}
// what was drawn, cropped, black on white
function padImage() {
  const dpr = pad.dpr || 1;
  const m = 16, W = pad.canvas.width / dpr, H = pad.canvas.height / dpr, b = pad.box;
  const sx = Math.max(0, b[0] - m), sy = Math.max(0, b[1] - m);
  const w = Math.min(W, b[2] + m) - sx, hh = Math.min(H, b[3] + m) - sy;
  const out = Object.assign(document.createElement('canvas'), { width: Math.round(w * dpr), height: Math.round(hh * dpr) });
  const o = out.getContext('2d');
  o.fillStyle = '#fff'; o.fillRect(0, 0, out.width, out.height);
  o.drawImage(pad.canvas, sx * dpr, sy * dpr, w * dpr, hh * dpr, 0, 0, out.width, out.height);
  return out;
}
function toggleDraw() {
  drawOpen = !drawOpen;
  if (drawOpen) pad ||= makePad();
  if (!drawOpen && pad && !pad.box) pad = null;
  redrawCapture();
  if (drawOpen) setTimeout(fitPad, 0);
}
function clearPad() { pad = drawOpen ? makePad() : null; redrawCapture(); if (drawOpen) setTimeout(fitPad, 0); }

// ---------- Today and This week: dated tasks from every list, with the calendar ----------
// Nothing is moved: a task dated today (or earlier and not done) simply shows in Today.
function dueItems() { return memoized('due', dueItemsScan); }
function dueItemsScan() {
  const out = [];
  for (const f of vault.list()) {
    if (!/\.md$/i.test(f.path) || HIDDEN.includes(section(f.path)) || !f.content?.includes('📅')) continue;
    const walk = (nodes) => { for (const n of nodes) { if (n.kind === 'md') continue; if (n.checkbox && !n.checked && n.due) out.push({ ...n, path: f.path }); walk(n.children || []); } };
    walk(md.parseList(f.content));
  }
  return out.sort((a, b) => a.due.localeCompare(b.due) || (a.time || '99').localeCompare(b.time || '99'));
}
// a calendar entry looks like a task (Levin, 8 Nov 2026): its title in a task's type, its time in grey under it as a
// task's time is, and a small calendar where a task has its tick box; an all-day one (a birthday) is its title alone
const eventRow = (e) => h('div', { class: 'event' + (e.start ? '' : ' allday') },
  h('span', { class: 'ev-mark', 'aria-hidden': 'true', html: pix(ICONS.week) }),
  h('span', { class: 'task-text' }, h('span', { class: 'item-text ev-title' }, e.title),
    e.start && h('span', { class: 'from ev-time' }, e.start + (e.end ? '–' + e.end : ''))));
// a dated task with a tick box; `file` is where it lives, `from` whether to name that list under it
function taskRow(x, today, { file = x.path, from = true, extra = null, swipeable = true, noDay = false, lift = null } = {}) {
  const tomorrow = iso(addDays(new Date(), 1));
  const row = h('div', { class: 'task-row' },
    lift && dragGrip(lift.start),
    checkbox(false, () => update(file, (t) => { const f = md.findItem(t, x); return f ? md.toggleItem(t, f.line) : t; })),
    h('span', { class: 'task-text' },
      // the text stays editable wherever a task shows (Today, This week, planning the week)
      textWithVoice(x.text, (v) => { if (v && v !== x.text) update(file, (t) => { const f = md.findItem(t, x); return f ? md.setItemText(t, f.line, v) : t; }); }, 'item-text'),
      // its description, grey under it and edited in place, as in the lists (Levin, 10 Nov 2026)
      x.notes?.length > 0 && h('div', { class: 'item-sub' }, editableNotes(x.notes, (v) => update(file, (t) => { const f = md.findItem(t, x); return f ? md.setItemNotes(t, f, v) : t; }))),
      // its open sub-tasks, ticked and edited in place, as in the lists: on Today and Week they were not shown at all, and
      // looked lost (Levin, 17 Nov 2026: "THIS TASK HAD A TON OF SUBTASKS ... WHERE DID IT GO?")
      x.children?.some((c) => c.kind !== 'md' && !c.checked) && h('div', { class: 'task-subs' }, (function subs(cs, d) {
        return cs.filter((c) => c.kind !== 'md' && !c.checked).map((c) => {
          // a sub-task moves on its own too (Levin, 2 Dec 2026: "I dont want to move the entire block always, but have the
          // ability to move individual subtasks as well"): its own grip (Mac), held (phone)
          const sub = { ...c, path: file };
          const el = h('div', { class: 'task-sub', style: d ? `margin-left:${d * 22}px` : null },
            lift && dragGrip((sx, sy) => liftTask(sub, el, sx, sy)),
            c.checkbox ? checkbox(false, () => update(file, (t) => { const f = md.findItem(t, c); return f ? md.toggleItem(t, f.line) : t; })) : h('span', { class: 'bullet dot' }),
            textWithVoice(c.text, (v) => { if (v && v !== c.text) update(file, (t) => { const f = md.findItem(t, c); return f ? md.setItemText(t, f.line, v) : t; }); }, 'item-text'));
          el._it = sub;
          el.addEventListener('contextmenu', (e) => { if (e.target.closest('[contenteditable]:focus')) return; e.stopPropagation(); taskMenu(e, file, sub); });
          return [lift ? swipe(el, { lift: { start: (sx, sy) => liftTask(sub, el, sx, sy), move: moveDrag, end: endDrag } }) : el, subs(c.children || [], d + 1)];
        });
      })(x.children, 0)),
      // under the task: its time, a past day, ↻ for repeats, and the list it lives in (not "This week": that's where tasks with a day are)
      from && (() => {
        // (no day shown: Levin, 15 Nov 2026, "Hide date labels only"; the task keeps its day)
        const bits = [x.time, x.repeat ? '↻' : '', file === THISWEEK ? '' : title(file)].filter(Boolean);
        return bits.length > 0 && h('a', { class: 'from', href: fileHref(file) }, bits.join(' · '));
      })()),
    extra,
    freshText(file, x.text) && h('i', { class: 'item-new', 'aria-label': 'new' }),
    swipeable && h('button', { class: 'more', 'aria-label': 'Details', onclick: () => openTaskSheet(file, x) }, '···'));
  // (in a text being edited the browser's own menu shows: Copy, Paste; [contenteditable] since 11 Dec 2026, as the texts are
  // "plaintext-only" and the old [contenteditable="true"] never matched them)
  row.addEventListener('contextmenu', (e) => { if (e.target.closest('[contenteditable]:focus')) return; taskMenu(e, file, x); });  // right-click on the Mac
  row._it = x;
  return lift ? swipe(row, { lift }) : row;
}

// a ticked task stays in sight for the day, struck through; one tap on its tick brings it back (a slip of the thumb)
const planned = (x) => x.due || x.path === THISWEEK;  // what was on the week: not shopping, questions or the dailies
function doneRow(x) {
  return h('div', { class: 'wk-done done-row' },
    h('button', { class: 'check on', role: 'checkbox', 'aria-checked': 'true', 'aria-label': 'Mark not done', title: 'Not done after all',
      onclick: () => update(x.path, (t) => { const f = md.findItem(t, x); return f && f.checked ? md.toggleItem(t, f.line) : t; }) }),
    h('span', { html: renderInline(vault, x.text) }));
}

function dayView() {
  const now = new Date(), today = iso(now);
  const held = (x) => ({ start: (sx, sy) => liftTask(x, rowOf(x), sx, sy), move: moveDrag, end: endDrag });
  const rowOf = (x) => [...document.querySelectorAll('.day-page .task-row')].find((r) => r._it === x);
  const due = dueItems().filter((x) => x.due <= today);
  // today's calendar on top of today's tasks, as on Week (Levin, 8 Nov 2026)
  const evs = calendarEvents().filter((e) => e.date === today).sort((a, b) => (a.start || '').localeCompare(b.start || ''));
  return h('div', { class: 'page day-page' },
    pageHead('Planner', 'Today'),
    // in their own boxes, each named (Levin, 10 Nov 2026): the calendar, then one box of tasks. What is left from earlier
    // days joins it at the bottom, newest first and without its date, so the newest are always on top (Levin, 11 Nov 2026)
    evs.length > 0 && h('section', { class: 'agenda agenda-cal' }, h('div', { class: 'agenda-head' }, 'Calendar'), evs.map((e) => eventRow(e))),
    due.length > 0 && h('section', { class: 'agenda', 'data-day': today }, h('div', { class: 'agenda-head' }, 'Tasks'),
      [...due.filter((x) => x.due >= today), ...due.filter((x) => x.due < today).sort((a, b) => b.due.localeCompare(a.due))].map((x) => taskRow(x, today, { noDay: true, lift: held(x) }))),
    !due.length && !evs.length && emptyState('Nothing today'),
    // Dailies and Smo with their name inside the card, small and grey, as Earlier (Levin, 10 Nov 2026); the name opens the list
    // Smo's list without its own Completed: what was ticked there joins Today's one Completed, at the bottom
    vault.exists(TELL_SMO) && h('section', { class: 'tell-smo' },
      (() => { const l = listView(TELL_SMO, vault.read(TELL_SMO)); l.querySelector(':scope > .completed')?.remove(); return cardHead(l, TELL_SMO, title(TELL_SMO)); })()),
    // Smo first, then Dailies (Levin, 11 Nov 2026)
    vault.exists(DAILIES) && h('section', { class: 'tell-smo' }, cardHead(dailiesView(), DAILIES, 'Dailies')),
    // what was ticked today, folded as in a list, always at the very bottom; open it to untick one
    (() => {
      const smoDone = md.parseList(vault.read(TELL_SMO) || '').filter((x) => x.kind === 'item' && x.checked).map((x) => ({ ...x, path: TELL_SMO }));
      const dn = [...doneOn(today).filter(planned), ...smoDone], open = doneOpen.has('#/day');
      return dn.length > 0 && h('div', { class: 'completed day-done' },
        h('button', { class: 'completed-head', onclick: () => toggleDone('#/day') },
          h('span', { class: 'label' }, open ? `Completed · ${dn.length}` : 'Completed')),
        open && dn.map(doneRow),
        open && h('button', { class: 'link clear-done', onclick: () => clearItems(dn) }, 'Clear completed'));
    })(),
    null);
}

const cardHead = (card, path, name) => { card.prepend(h('a', { class: 'agenda-head card-head', href: fileHref(path) }, name)); return card; };

// ---------- people: every mention of someone, across lists, logs and notes ----------
// Notes/People.md lists them, one per line: "- Smo: Smi" (name, then other names for the same person)
function people() {
  return (vault.read(PEOPLE) || '').split('\n').map((l) => l.match(/^\s*[-*]\s+([^:]+?)\s*(?::\s*(.*))?$/)).filter(Boolean)
    .map((m) => ({ name: m[1].trim(), names: [m[1], ...(m[2] || '').split(',')].map((x) => x.trim()).filter(Boolean) }));
}
// adding someone, and their other names (aliases): one line each in Notes/People.md, "- Name: alias, alias"
function setPerson(old, name, aliases) {
  const line = `- ${name}${aliases.length ? ': ' + aliases.join(', ') : ''}`;
  update(PEOPLE, (t) => {
    const L = t.split('\n'), i = old == null ? -1 : L.findIndex((l) => (l.match(/^\s*[-*]\s+([^:]+?)\s*(?::|$)/) || [])[1]?.trim() === old);
    if (i >= 0) L[i] = line;
    else {
      // after the last person, above the page's own words at the bottom (Levin, 11 Nov 2026)
      const last = L.reduce((k, l, j) => (/^\s*[-*]\s+/.test(l) ? j : k), -1);
      if (last >= 0) L.splice(last + 1, 0, line); else { while (L.length && !L.at(-1).trim()) L.pop(); L.push(line, ''); }
    }
    return L.join('\n');
  });
  if (old != null && old !== name && route().view === 'person') location.hash = `#/people/${encodeURIComponent(name)}`;
}
const splitNames = (v) => v.split(',').map((x) => x.trim()).filter(Boolean);
function addPerson() {
  const name = prompt('Name')?.trim(); if (!name) return;
  if (people().some((p) => p.name.toLowerCase() === name.toLowerCase())) return toast('Already in People');
  setPerson(null, name, splitNames(prompt(`Other names for ${name} (with commas), if any`) || ''));
}
function editAliases(name) {
  const p = people().find((x) => x.name === name); if (!p) return;
  const v = prompt(`Other names for ${name} (with commas)`, p.names.slice(1).join(', '));
  if (v != null) setPerson(name, name, splitNames(v));
}
function personView(name) {
  const p = people().find((x) => x.name === name) || { name, names: [name] };
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|[^\\p{L}])(${p.names.map(esc).join('|')})(?![\\p{L}])`, 'u');
  const hits = [];
  for (const f of vault.list()) {
    if (!/\.md$/i.test(f.path) || ['System', 'Backups'].includes(section(f.path)) || f.path === PEOPLE || !f.content) continue;
    const lines = f.content.slice(md.splitFrontmatter(f.content).bodyStart).split('\n').filter((l) => re.test(l));
    if (lines.length) hits.push({ path: f.path, lines });
  }
  const total = hits.reduce((n, x) => n + x.lines.length, 0);
  return h('div', { class: 'page person-page' },
    pageHead('People', p.name),
    // the other names, tap to change them (or add some)
    people().some((x) => x.name === p.name) && h('button', { class: 'link person-aliases', onclick: () => editAliases(p.name) }, p.names.length > 1 ? 'Also: ' + p.names.slice(1).join(', ') : 'Add other names'),
    hits.map((x) => h('section', { class: 'week-day' },
      h('div', { class: 'day-head' }, h('a', { class: 'label', href: fileHref(x.path) }, title(x.path)), h('span', { class: 'meta' }, String(x.lines.length))),
      h('div', { class: 'wk-box' }, x.lines.slice(0, 50).map((l) => h('div', { class: 'mention', html: renderInline(vault, /^\s*\|/.test(l) ? l.split(/(?<!\\)\|/).map((c) => c.trim()).filter((c) => c && c !== '/').join(' · ') : l.replace(/^\s*(?:#+\s+|(?:[-*+]\s+)?(?:\[[ xX]\]\s+)?)/, '').trim()) }))))),
    !hits.length && emptyState('No mentions yet'));
}

// ---------- the Library of Ohara: the works that came in with the latest run (System/Library.md, by tools/library_index.py) ----------
const LIBRARY = 'System/Library.md';
function libraryView() {
  const text = vault.read(LIBRARY) || '', fm = md.splitFrontmatter(text);
  const works = text.slice(fm.bodyStart).split('\n').filter((l) => l.startsWith('- '))
    .map((l) => { const [key, title = '', folder = '', added = ''] = l.slice(2).split(' | '); return { key, title, folder, added }; })
    .filter((w) => w.added).sort((a, b) => b.added.localeCompare(a.added));
  // the latest batch: everything that arrived within half a day of the newest one
  const newest = works[0] ? new Date(works[0].added.replace(' ', 'T')) : null;
  const batch = newest ? works.filter((w) => newest - new Date(w.added.replace(' ', 'T')) < 14 * 3600e3) : [];
  const name = (k) => k.replace(/^(.+?)(\d{4}[a-z]?)$/, (_, a, y) => `${a.replace(/:/g, ' & ')} ${y}`);
  return h('div', { class: 'page library-page' },
    pageHead('Lab', 'Library', newest ? dayLabel(iso(newest)) : ''),
    batch.map((w) => h('div', { class: 'lib-row' }, h('span', { class: 'lib-key' }, name(w.key)),
      h('span', { class: 'lib-title' }, w.title || w.key, w.folder && h('span', { class: 'lib-folder' }, ` · ${w.folder}`)))));
}

// ---------- tags: #smo, #work anywhere in a line; a page per tag gathers them from every list and note ----------
let tagCache = null;  // rebuilt whenever files change (render())
function tagIndex() {
  if (tagCache) return tagCache;
  const idx = {};  // tag → [{ path, node }] (open tasks and plain lines, not ticked ones)
  for (const f of vault.list()) {
    if (!/\.md$/i.test(f.path) || ['System', 'Backups'].includes(section(f.path)) || !f.content?.includes('#')) continue;
    const walk = (nodes) => { for (const n of nodes) {
      if (n.kind === 'md') continue;
      if (!n.checked) {
        // tags in a link's words or address don't count (a video titled "… #fitness")
        const bare = n.text.replace(/\[[^\]]*\]\([^)]*\)|https?:\/\/\S+|\[\[[^\]]*\]\]/g, ' ');
        for (const m of bare.matchAll(TAG)) { const k = m[2].toLowerCase(); if (!(idx[k] ||= []).some((x) => x.node === n)) idx[k].push({ path: f.path, node: n }); }
      }
      walk(n.children || []);
    } };
    walk(md.parseList(f.content));
  }
  return (tagCache = idx);
}
function tagView(name) {
  const hits = tagIndex()[name] || [], today = iso(new Date());
  const byFile = {};
  for (const x of hits) (byFile[x.path] ||= []).push(x.node);
  const others = Object.entries(tagIndex()).filter(([k]) => k !== name).sort((a, b) => b[1].length - a[1].length);
  return h('div', { class: 'page tag-page' },
    pageHead('Tags', '#' + name),
    Object.entries(byFile).map(([path, nodes]) => h('section', { class: 'week-day' },
      h('div', { class: 'day-head' }, h('a', { class: 'label', href: fileHref(path) }, title(path)), h('span', { class: 'meta' }, String(nodes.length))),
      h('div', { class: 'wk-box' }, nodes.map((n) => n.checkbox ? taskRow({ ...n, path }, today, { from: false })
        : h('div', { class: 'mention', html: renderInline(vault, n.text) }))))),
    !hits.length && emptyState('Nothing here'),
    others.length > 0 && h('p', { class: 'tag-others' }, others.map(([k, v]) => h('a', { class: 'tag', href: `#/tag/${encodeURIComponent(k)}` }, `#${k} ${v.length}`))));
}

// Dailies: ticked counts for today only; tomorrow every daily is open again (the ✅ date says when it was last done)
const dailyItems = () => md.parseList(vault.read(DAILIES) || '').filter((x) => x.kind === 'item');
const dailiesLeft = () => dailyItems().filter((x) => !(x.checked && x.done === iso(new Date()))).length;
function dailiesView() {
  const today = iso(new Date());
  return h('div', { class: 'list dailies' }, dailyItems().map((it) => {
    const done = it.checked && it.done === today;
    // a daily ticks in place (struck through for the rest of the day) instead of falling away; tap again to untick
    const toggle = () => update(DAILIES, (t) => { const f = md.findItem(t, it); return f ? md.setItemFields(t, f.line, done ? { checked: false, done: null } : { checked: true, done: today }) : t; });
    const lift = { start: (x, y) => liftRow(DAILIES, it, el, x, y), move: moveDrag, end: endDrag };  // held (phone) or by its grip (Mac): into another order
    const el = h('div', { class: 'item' + (done ? ' done' : '') }, swipe(h('div', { class: 'item-row' },
      dragGrip(lift.start),
      h('button', { class: 'check plain' + (done ? ' on' : ''), role: 'checkbox', 'aria-checked': String(done), 'aria-label': done ? 'Mark not done' : 'Mark done', onclick: toggle }),
      h('div', { class: 'item-main' }, h('div', { class: 'item-text', html: renderInline(vault, it.text) }),
        it.notes.length > 0 && h('div', { class: 'item-sub' }, h('span', { class: 'notes', html: renderInline(vault, it.notes.map((n) => n.text).join(' · ')) })))), { lift }));
    el.dataset.depth = 0; el._it = it;  // for dragging
    return el;
  }));
}

// right-click Today (Mac): bring everything from earlier days to today, or copy the day's tasks
function todayMenu(e) {
  const today = iso(new Date()), due = dueItems().filter((x) => x.due <= today), late = due.filter((x) => x.due < today);
  contextMenu(e, [
    ['Add a task for today', () => openQuickAdd('today')],
    barToggle('day'),
    late.length > 0 && [`Move ${late.length} from earlier to today`, () => withUndo('Moved to today', [...new Set(late.map((x) => x.path)), THISWEEK], () => { for (const x of late) setDay(x.path, x, today); })],
    due.length > 0 && ['Copy as text', () => copyText(due.map((x) => `- ${x.text}`).join('\n'), 'Copied as text')],
  ]);
}
// right-click the Filer (Mac)
function filerMenu(e) {
  const items = md.parseList(vault.read(INBOX) || '').filter((x) => x.kind === 'item');
  contextMenu(e, [
    ['Write something down', () => openQuickAdd()],
    items.some((x) => !x.checked) && ['Sort one by one', () => { location.hash = `#/sort/${encodeURIComponent(INBOX)}`; }],
    items.some((x) => x.checked) && ['Clear completed', () => withUndo('Cleared', [INBOX], () => clearCompleted(INBOX))],
    items.length > 0 && ['Copy as text', () => copyText(items.filter((x) => !x.checked).map((x) => `- ${x.text}`).join('\n'), 'Copied as text')],
  ]);
}

// right-click the Lab, the Calendar or Recent (Mac)
function pageMenu(e, key) {
  const go = (h) => () => { location.hash = h; };
  const today = iso(new Date()), evs = calendarEvents().filter((x) => x.date === today);
  contextMenu(e, [...(key === 'lab' ? [
    vault.exists(PEOPLE) && ['People', go('#/people')],
  ] : key === 'calendar' ? [
    ['Go to today', () => { location.hash = '#/calendar'; setTimeout(() => $('#cal-now')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300); }],
    evs.length > 0 && ["Copy today's events", () => copyText(evs.map((x) => `- ${x.start ? x.start + ' ' : ''}${x.title}`).join('\n'), 'Copied')],
  ] : key === 'recent' ? [
    ['Refresh', () => { recentCache = null; location.hash = '#/recent'; renderMain(); }],
  ] : []), barToggle(key)]);
}

// what was typed in a task's words, as it goes into the file (left, the row may show them drawn)
document.addEventListener('input', (e) => { if (e.target.matches?.('.item-text')) e.target._typed = e.target.textContent.trim(); }, true);
// right-click a task (Mac): the quick things; on a link in its words, what Safari's menu has for a link comes first
function taskMenu(e, path, it) {
  const a = e.target.closest?.('[contenteditable] a[href]'), own = a?.getAttribute('href')[0] === '#';
  // (when the click ended the writing in its own words, the file is what it was with the words typed in the row written into it, and `it` still
  // has the old ones. Any other change of the line is another task: this one was taken away on another device, and nothing must happen to that one)
  const typed = e.target.closest?.('.item-row, .task-sub, .task-row')?.querySelector('.item-text')?._typed, voices = (it.text.match(/!\[\[[^\]]+\]\]/g) || []).filter((x) => AUDIO.test(x.slice(3, -2)));
  const t = vault.read(path), mine = typed != null && it.src && md.setItemText(it.src, it.line, [typed, ...voices].filter(Boolean).join(' '));
  if (mine && mine === t) it = { ...it, ...md.parseItemLine(t.split('\n')[it.line]), src: t };
  const at = (fn) => update(path, (t) => { const f = md.findItem(t, it); return f ? fn(t, f) : t; });
  contextMenu(e, [
    a && ['Open link', () => { if (!own && /^https?:/.test(a.href)) openOut(a.href); else location.href = a.href; }],
    a && !own && ['Copy link', () => copyText(a.href, 'Link copied')],
    ['File into…', () => openMoveSheet(path, it)],  // (ticking is the box's, a day is File into's: Levin, 24 Dec 2026)
    it.checkbox && !it.checked && ['Add sub-task', () => openTaskSheet(path, it, true)],  // (a new one: Levin, 25 Dec 2026. Under a ticked task it would be hidden)
    ...nestActions(path, it),  // 'Out of …' (2 Dec 2026)
    ['Details', () => openTaskSheet(path, it)],
    ['Copy', () => copyText(it.text)],
    ['Delete', () => withUndo('Deleted', [path], () => at((t, f) => md.deleteItem(t, f))), 'danger'],
  ]);
}

// moving a task to another day: a small clock button opening the week's days
function dayMenu(file, x) {
  const now = new Date(), d = (n) => iso(addDays(now, n));
  const opts = [['', 'Move to…'], [d(0), 'Today'], [d(1), 'Tomorrow'], ...[2, 3, 4, 5, 6].map((n) => [d(n), weekday(d(n))]),
    [d(((8 - now.getDay()) % 7) || 7) + '#', 'Next week'], ['none', 'No day']];
  return h('label', { class: 'day-move', title: 'Move to another day' }, h('i', { class: 'clock', 'aria-hidden': 'true' }),
    h('select', { 'aria-label': 'Move to another day', onchange: (e) => {
      const v = e.target.value.replace('#', ''); if (!v) return;
      withUndo(v === 'none' ? 'No day' : `Moved to ${dayLabel(v)}`, [file, THISWEEK], () => setDay(file, x, v === 'none' ? null : v));
    } }, opts.map(([v, l]) => h('option', { value: v }, l))));
}

// Shopping: what to buy now goes under "To buy"; anything new also joins "Usual items" (plain, for reference)
const SHOP = 'Lists/Shopping.md';
const foldFind = (t) => t.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function shopAdd(t, text) {
  const L = t.split('\n'), item = text.replace(/\s*📅\s*\S+/, '').trim();
  const at = L.findIndex((l) => /^#{1,6}\s+to buy\s*$/i.test(l));
  if (at < 0) return md.addItem(t, item, { top: true });
  let k = at + 1; while (k < L.length && !L[k].trim()) k++;
  const same = (l) => l.replace(/^\s*- (\[[ xX]\] )?/, '').trim().toLowerCase() === item.toLowerCase();
  if (!L.some((l) => l.startsWith('- [ ] ') && same(l))) L.splice(k, 0, `- [ ] ${item}`);  // already on it: once is enough
  const u = L.findIndex((l) => /^#{1,6}\s+usual items\s*$/i.test(l));
  if (u >= 0 && !L.slice(u + 1).some(same)) {
    let e = u + 1; while (e < L.length && !/^#{1,6}\s/.test(L[e])) e++;
    while (e > u + 1 && !L[e - 1].trim()) e--;
    L.splice(e, 0, `- ${item}`);
  }
  return L.join('\n');
}

// a usual item taken off To buy again: its open line under To buy goes (Usual items keeps it)
function offToBuy(t, text) {
  const L = t.split('\n'), at = L.findIndex((l) => /^#{1,6}\s+to buy\s*$/i.test(l)), u = L.findIndex((l) => /^#{1,6}\s+usual items\s*$/i.test(l));
  const i = L.findIndex((l, k) => k > at && (u < 0 || k < u) && l.startsWith('- [ ] ') && l.slice(6).trim().toLowerCase() === text.trim().toLowerCase());
  if (i < 0) return t;
  let j = i + 1; while (j < L.length && /^(\t|  )/.test(L[j])) j++;  // with its notes
  L.splice(i, j - i);
  return L.join('\n');
}

// giving a task a day: General To-Do is the undated backlog, so a task there that gets a day moves into This week
function setDay(file, it, date) {
  if (file === TASKS && date) return moveToWeek(file, it, date);
  update(file, (t) => { const f = md.findItem(t, it); if (!f) return t; const u = md.setItemDue(t, f.line, date); return date && date !== f.due ? md.toTop(u, f) : u; });
}

// tasks ticked off on a day (✅ that day), from every list
function doneOn(d) {
  return memoized('done:' + d, () => {
    const out = [];
    for (const f of vault.list()) {
      if (!/\.md$/i.test(f.path) || ['System', 'Backups'].includes(section(f.path)) || !f.content?.includes('✅ ' + d)) continue;
      // a task ticked that day stands for its sub-tasks, ticked with it (3 Dec 2026): one row, and unticking it opens them too
      const walk = (nodes) => { for (const n of nodes) { if (n.kind === 'md') continue; if (n.checked && n.done === d) out.push({ ...n, path: f.path }); else walk(n.children || []); } };
      walk(md.parseList(f.content));
    }
    return out;
  });
}

// move a task from another list (Tasks) into This week, with its day
function moveToWeek(from, it, date) {
  const src = vault.read(from) || '';
  const f = md.findItem(src, it); if (!f) return;
  const block = md.extractBlock(src, f);
  block[0] = md.setItemDue(block[0], 0, date);
  update(THISWEEK, (t) => md.insertBlock(t, block, { top: true }));
  update(from, (t) => { const g = md.findItem(t, it); return g ? md.deleteItem(t, g) : t; });
}

// a day's heading (Levin, 8 Nov 2026): "Today (Sunday, 8 Nov)", "Tomorrow (Monday, 9 Nov)", "Tuesday (10 Nov)", the brackets lighter
function dayName(d) {
  const now = new Date(), rel = { [iso(now)]: 'Today', [iso(addDays(now, 1))]: 'Tomorrow', [iso(addDays(now, -1))]: 'Yesterday' }[d];
  const date = new Date(d + 'T12:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return [h('span', { class: 'dh-rel' }, rel || weekday(d)), h('span', { class: 'dh-more' }, rel ? ` (${weekday(d)}, ${date})` : ` (${date})`)];
}
// Week shows one day at a time (Levin, 10 Nov 2026: no scrolling through the week): the seven days from today as letters,
// on the phone in a row above the bottom bar, on the Mac beside the day's name; a task dragged onto a letter moves there
let weekSel = null;
function weekView(path, text) {
  const now = new Date(), today = iso(now);
  // only the days ahead, tomorrow first (Levin, 11 Nov 2026: today has its own page)
  const days = [...Array(7)].map((_, i) => iso(addDays(now, i + 1)));
  const sel = days.includes(weekSel) ? weekSel : days[0];
  const past = [3, 2, 1].map((n) => iso(addDays(now, -n)));  // (Completed still shows what was ticked on these)
  const name = (d) => weekday(d);  // today is marked by its underline
  const op = (fn) => update(path, fn);
  const due = dueItems(), evs = calendarEvents();
  const open = md.parseList(text).filter((s) => s.kind === 'item' && s.checkbox && !s.checked);
  const dayPick = (onpick) => h('select', { class: 'day-pick', 'aria-label': 'Day', onchange: (e) => e.target.value && onpick(e.target.value) },
    h('option', { value: '' }, 'Day…'), days.map((d, i) => h('option', { value: d }, name(d, i))));
  const later = due.filter((x) => x.due > days[6] && x.path === path);
  // a day (Levin, 10 Nov 2026): its name outside, then a white box for the calendar and one for the tasks; a day with
  // neither shows the empty box
  const dayHead = (label) => h('div', { class: 'day-head' }, h('span', { class: 'label' }, label));
  const tasksOn = (d) => due.filter((x) => x.due === d);
  const eventsOn = (d) => evs.filter((e) => e.date === d).sort((a, b) => (a.start || '').localeCompare(b.start || ''));
  // on the phone a swipe along the day row goes to the next or the previous day (Levin, 10 Nov 2026); elsewhere a swipe
  // still changes the page in the bottom bar
  const swipeDays = (row) => {
    let x0 = null, y0 = 0;
    row.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
    row.addEventListener('touchend', (e) => {
      if (x0 === null) return; const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0; x0 = null;
      if (Math.abs(dx) < 40 || Math.abs(dy) > Math.abs(dx)) return;
      const j = Math.min(days.length - 1, Math.max(0, days.indexOf(sel) + (dx < 0 ? 1 : -1)));
      if (days[j] !== sel) { weekSel = days[j]; renderMain(); scrollTo(0, 0); }
    });
    return row;
  };
  // the day picker: a letter a day, tomorrow first
  const letters = (cls) => h('div', { class: 'week-strip ' + cls, role: 'tablist', 'aria-label': 'Day' },
    days.map((d) => h('button', { class: 'ws-day' + (d === sel ? ' on' : ''),
      role: 'tab', 'aria-selected': String(d === sel), 'aria-label': weekday(d), title: weekday(d), 'data-drop-day': d,
      onclick: () => { weekSel = d; renderMain(); scrollTo(0, 0); } }, weekday(d).slice(0, 1))));
  // named and spaced as on Today (Levin, 11 Nov 2026)
  const boxes = (es, ts) => [es.length > 0 && h('div', { class: 'wk-box wk-cal' }, h('div', { class: 'agenda-head' }, 'Calendar'), es), ts.length > 0 && h('div', { class: 'wk-box wk-tasks' }, h('div', { class: 'agenda-head' }, 'Tasks'), ts),
    !es.length && !ts.length && emptyState('Nothing planned')];  // the dashed empty box, as elsewhere (Levin, 10 Nov 2026)
  return h('div', { class: 'week' },
    h('form', { class: 'add-item week-add', onsubmit: async (e) => {
      e.preventDefault(); const i = $('input', e.target); const raw = i.value.trim();
      if (!recording?.own) await stopRecording();
      if (voice) {
        // a spoken plan ("Monday … Tuesday …") goes to the Filer as a This week card: once it is text,
        // Stella splits it into one dated task per day
        const now = new Date();
        const name = `Voice ${iso(now)} ${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}.${voice.ext}`;
        await vault.write(`attachments/${name}`, voice.blob);
        update(INBOX, (t) => md.addItem(t, ['This week:', raw, `![[${name}]]`].filter(Boolean).join(' '), { top: true }));
        URL.revokeObjectURL(voice.url); voice = null; i.value = ''; renderMain();
        return;
      }
      if (!raw) return;
      const { text: v, due: d } = parseCapture(raw);
      op((t) => md.addItem(t, v + (d ? ` 📅 ${d}` : ''), { top: true }));
      i.value = ''; setTimeout(() => $('.week .add-item input')?.focus(), 30);
    } }, h('span', { class: 'plus' }, '+'), h('input', { type: 'text', placeholder: 'Add to this week, or speak your plan', title: 'MO:, DI:, morgen: … at the start sets the day', enterkeyhint: 'done', autocomplete: 'off', 'data-keep': 'add-week' }),
      recordButton()),
    recSaid(),
    voice && h('div', { class: 'voice-chip' }, h('audio', { controls: true, src: voice.url }), h('span', { class: 'rec-time' }, clock(voice.secs)),
      h('button', { class: 'link', onclick: () => $('.week .add-item').requestSubmit() }, 'Add')),
    h('div', { class: 'week-days' },
      (() => {
        const d = sel, ts = tasksOn(d), es = eventsOn(d);
        return h('section', { class: 'week-day', 'data-day': d },
          h('div', { class: 'day-head wk-head' }, h('span', { class: 'label' }, dayName(d)), isMobile() ? '' : letters('ws-inline')),
          boxes(es.map((e) => eventRow(e)), ts.map((x) => { let el; el = taskRow(x, today, { noDay: true, lift: { start: (sx, sy) => liftTask(x, el, sx, sy), move: moveDrag, end: endDrag } }); return el; })));
      })()),
    // (the phone's row hangs on the body, so the page's slide-in can't carry it)
    isMobile() && (() => { const s = swipeDays(letters('ws-fixed')); setTimeout(() => { $('body > .ws-fixed')?.remove(); if (route().path === path) document.body.append(s); }, 0); return ''; })(),
    later.length > 0 && h('section', { class: 'week-day' }, dayHead('Later'), boxes([], later.map((x) => taskRow(x, today)))),
    open.some((s) => !s.due) && h('section', { class: 'week-day' }, dayHead('No day yet'),
      boxes([], open.filter((s) => !s.due).map((it) => taskRow(it, today, { file: path, from: false,
        extra: dayPick((d) => op((t) => { const f = md.findItem(t, it); return f ? md.toTop(md.setItemDue(t, f.line, d), f) : t; })) })))),
    // one Completed for the whole week, at the very bottom (Levin, 8 Nov 2026): what was ticked today and on the days
    // above, newest first, then anything else ticked in This week; tap a tick to bring a task back
    (() => {
      const seen = new Set(), key = (x) => x.path + '\n' + x.text;
      const dn = [today, ...[...past].reverse()].flatMap((d) => doneOn(d).filter(planned))
        .concat(md.parseList(text).filter((x) => x.kind === 'item' && x.checked).map((x) => ({ ...x, path })))
        .filter((x) => !seen.has(key(x)) && seen.add(key(x)));
      const shown = doneOpen.has('#/week');
      return dn.length > 0 && h('div', { class: 'completed day-done' },
        h('button', { class: 'completed-head', onclick: () => toggleDone('#/week') },
          h('span', { class: 'label' }, shown ? `Completed · ${dn.length}` : 'Completed')),
        shown && dn.map(doneRow),
        shown && h('button', { class: 'link clear-done', onclick: () => clearItems(dn) }, 'Clear completed'));
    })());
}

// ---------- calendar: a read-only mirror of your calendars (System/Calendar.md, refreshed hourly on GitHub) ----------
function calendarEvents() {
  const out = [];
  for (const l of (vault.read(CALENDAR) || '').split('\n')) {
    const m = l.match(/^-\s+(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}:\d{2})(?:\s*[–-]\s*(\d{1,2}:\d{2}))?)?\s+(.+)$/);
    if (m) out.push({ date: m[1], start: m[2], end: m[3], title: m[4] });
  }
  return out;
}


// ---------- journal: write, speak or draw; an entry lands under its day (Levin, 22 Dec 2026: "I want to be able to record a
// voice note or write a note or draw a picture"). A recording becomes text on GitHub; its words are tidied later by Claude on
// the Mac (tools/journal.py), never here ----------
const NEW_JOURNAL = '---\ntitle: Journal\nfolder: Logs\norder: 0\n---\n';  // the file is made with the first entry
const sendOnCmdEnter = (fn) => (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing) { e.preventDefault(); fn(e); } };
let draftTimer = 0;
// what is written and not yet added is kept on this device, also when the app is closed
function keepJournalDraft(text, wait = 0) { ui.journalDraft = text.trim() ? text : ''; clearTimeout(draftTimer); draftTimer = setTimeout(saveUi, wait); }
addEventListener('pagehide', () => saveUi());
// newest first: a day's heading, under it its entries, each with its time (tools/journal.py writes the same form)
function addToJournal(entry, now = new Date()) {
  const heading = `## ${longDate(now)} ${now.getFullYear()}`, two = (n) => String(n).padStart(2, '0');
  // every new line is a paragraph; a # at its start stays a sign and never looks like a new day
  const line = `**${two(now.getHours())}:${two(now.getMinutes())}** ${entry.trim().replace(/^(#{1,6}\s)/gm, '\\$1').replace(/\s*\n\s*/g, '\n\n')}`;
  update(JOURNAL, (t) => {
    t = t || NEW_JOURNAL;
    const at = md.splitFrontmatter(t).bodyStart, head = t.slice(0, at).replace(/\n*$/, '\n');
    // (phone and Mac writing at the same moment can leave two entries without an empty line between them)
    const body = t.slice(at).replace(/^\n+/, '').replace(/([^\n])\n(?=\*\*\d\d:\d\d\*\* |## )/g, '$1\n\n');
    const same = body.startsWith(heading + '\n') || body.trim() === heading;
    return `${at ? head : ''}${heading}\n\n${line}\n${same ? body.slice(heading.length).replace(/^\n*/, '\n') : body ? '\n' + body : ''}`;
  });
}
// the text with the drawing and the recording that wait beside it; false when there is nothing to add
async function sendToJournal(text) {
  if (!text.trim() && !voice && !pad?.box) return false;
  const now = new Date();
  addToJournal([text.trim(), ...await captured(now)].filter(Boolean).join('\n'), now);
  return true;
}
function journalBox() {
  const area = h('textarea', { rows: 3, placeholder: 'Write, speak or draw today’s entry.', 'aria-label': 'Today’s entry', 'data-keep': 'journal',
    oninput: () => { keepJournalDraft(area.value, 400); grow(area); }, onkeydown: sendOnCmdEnter(() => add()) });
  area.value = ui.journalDraft || '';
  if (area.value) requestAnimationFrame(() => grow(area));
  const add = async () => {
    await stopRecording();
    if (!await sendToJournal(ui.journalDraft || '')) return;
    keepJournalDraft(''); pad = null; drawOpen = false;
    const f = $('.journal-box textarea'); if (f) f.value = '';
    redrawCapture();
  };
  if (drawOpen && pad) setTimeout(fitPad, 0);
  return h('form', { class: 'capture journal-box' + (drawOpen ? ' drawing' : ''), onsubmit: (e) => { e.preventDefault(); add(); } },
    area,
    drawOpen && pad?.canvas,
    !drawOpen && pad?.box && h('div', { class: 'sketch-chip' },
      h('img', { src: padImage().toDataURL(), alt: 'Drawing', title: 'Keep drawing', onclick: toggleDraw }),
      h('button', { type: 'button', class: 'quiet', 'aria-label': 'Remove drawing', onclick: clearPad }, '×')),
    voiceChip(() => redrawCapture()), recSaid(),
    h('div', { class: 'capture-tools' }, h('span', { class: 'hint' }, ''), recordButton(),
      h('button', { type: 'button', class: 'pen' + (drawOpen ? ' on' : ''), 'aria-label': drawOpen ? 'Close drawing' : 'Draw', 'aria-pressed': String(drawOpen), onclick: toggleDraw }, penIcon()),
      drawOpen && h('button', { type: 'button', class: 'quiet clear-pad', 'aria-label': 'Clear the drawing', title: 'Clear', onclick: clearPad }, '⌫'),
      h('button', { type: 'submit', class: 'add-card', title: 'Add (Cmd+Return)' }, 'Add')));
}

// ---------- sorting one by one: one item at a time, big; done, file, delete or skip ----------
let sortAt = null;  // how far a long card is read: [its text, its scroll]
function sortView(path) {
  const text = vault.read(path);
  if (text == null) return h('div', { class: 'page' }, pageHead('', 'Not found'));
  const skip = (ui.sortSkip ||= {})[path] ||= [];
  const open = md.parseList(text).filter((s) => s.kind === 'item' && !s.checked);
  const it = open.find((s) => !skip.includes(s.text));
  const left = open.filter((s) => !skip.includes(s.text)).length;
  const back = path === INBOX ? '#/' : fileHref(path);
  const next = () => renderMain();
  if (!it) return h('div', { class: 'page sort-page' }, pageHead('Sorting', title(path), ''),
    emptyState(skip.length ? `All sorted, ${skip.length} skipped` : 'All sorted'),
    skip.length > 0 && h('button', { class: 'review-link', onclick: (e) => { if (e.bounce) return; ui.sortSkip[path] = []; next(); } }, 'Go through the skipped ones'),
    h('p', {}, h('a', { class: 'review-link', href: back }, 'Back →')));
  const act = (label, fn) => h('button', { class: 'sort-btn', onclick: (e) => { if (!e.bounce) fn(); } }, label);  // (a bounced tap would take the next card too)
  const card = swipe(h('div', { class: 'sort-card' },
    h('div', { class: 'sort-text', html: renderInline(vault, it.text) }),
    it.notes.length > 0 && h('div', { class: 'notes-block' }, it.notes.map((n) => h('p', { html: renderInline(vault, n.text) }))),
    it.children.length > 0 && h('div', { class: 'meta' }, `${it.children.length} sub-item${it.children.length > 1 ? 's' : ''} go with it`)), {
    left: { label: 'Done', run: () => withUndo('Done', [path], () => update(path, (t) => { const f = md.findItem(t, it); return f ? md.toggleItem(t, f.line) : t; })) },
    right: { label: 'File', run: () => openMoveSheet(path, it) },
  });
  const mine = sortAt && (sortAt[0] === it.text || (sortAt[2] === open.length && sortAt[0].slice(0, 40) === it.text.slice(0, 40) && !open.some((s) => s.text === sortAt[0])));  // (the same card, also when the other device changed its text)
  if (mine) { const top = sortAt[1]; requestAnimationFrame(() => { card.scrollTop = top; }); } else sortAt = null;
  card.addEventListener('scroll', () => { if (card.isConnected) sortAt = [it.text, card.scrollTop, open.length]; }, { passive: true });
  return h('div', { class: 'page sort-page' },
    pageHead('Sorting', title(path)),
    card,
    h('div', { class: 'sort-actions' },
      act('File into…', () => openMoveSheet(path, it)),
      act('Done', () => withUndo('Done', [path], () => update(path, (t) => { const f = md.findItem(t, it); return f ? md.toggleItem(t, f.line) : t; }))),
      act('Skip', () => { skip.push(it.text); next(); }),
      act('Delete', () => withUndo('Deleted', [path], () => update(path, (t) => { const f = md.findItem(t, it); return f ? md.deleteItem(t, f) : t; })))),
    h('a', { class: 'review-link quiet-link', href: back }, 'Stop sorting'));
}

// ---------- Recent: what changed lately, and who did it (from the vault's history) ----------
let recentCache = null;
const SOURCE = [[/^(Update|Add|Delete) /, 'You'], [/^Filed from the board/, 'Filer'], [/^Voice notes transcribed/, 'Voice'], [/^Nightly/, 'Nightly'],
  [/^Calendar/, 'Calendar'], [/^(Mac |Update from Mac)/, 'Mac']];
const sourceOf = (msg) => (SOURCE.find(([re]) => re.test(msg)) || [0, 'Other'])[1];
// a commit's patch → what happened to items: added (+), ticked (✓), removed (−)
function changesIn(files) {
  const out = [];
  for (const f of files || []) {
    const p = f.filename || '';
    // (the Heartbeat log has its own page: its lines stay out of Recent, Levin, 10 Nov 2026)
    if (/^System\/(Activity|Calendar|Health|Heartbeat|link-titles)|^\.github\//.test(p)) continue;
    if (/^attachments\//.test(p)) { if (/Voice /.test(p)) continue; out.push({ path: p, lines: [['+', p.split('/').pop()]] }); continue; }
    if (!/\.md$/.test(p)) continue;
    const core = (l) => { const m = l.match(/^\s*[-*] (?:\[([ xX])\] )?(.*?)(?:\s+📅\s*\S+)?(?:\s+✅\s*\S+)?\s*$/); return m ? { done: /[xX]/.test(m[1] || ''), box: !!m[1], text: m[2] } : null; };
    const plus = [], minus = [];
    for (const l of (f.patch || '').split('\n')) {
      if (/^\+(?!\+\+ )/.test(l)) { const c = core(l.slice(1)); if (c && c.text) plus.push(c); }
      if (/^-(?!-- )/.test(l)) { const c = core(l.slice(1)); if (c && c.text) minus.push(c); }
    }
    const lines = [];
    for (const c of plus) {
      const was = minus.find((x) => x.text === c.text);
      if (was) { if (c.done && !was.done) lines.push(['✓', c.text]); was.used = true; }
      else lines.push(['+', c.text]);
    }
    for (const c of minus) if (!c.used) lines.push(['−', c.text]);
    if (lines.length) out.push({ path: p, lines });
  }
  return out;
}
async function loadRecent() {
  const b = vault.backend;
  if (!b?.history) { recentCache = { error: 'Recent needs the connection to GitHub.' }; return; }
  try {
    const list = await b.history(50);  // further back than before: the Mac's hourly syncs are mostly Heartbeat lines
    const top = list.slice(0, 50);
    const details = await Promise.all(top.map((c) => b.commit(c.sha).catch(() => null)));
    recentCache = { at: Date.now(), items: top.map((c, i) => ({ msg: c.commit.message.split('\n')[0], at: c.commit.author?.date || c.commit.committer?.date, changes: changesIn(details[i]?.files) })) };
  } catch (e) { recentCache = { error: e.message }; }
  if (route().view === 'recent') renderMain();
}
// Recent: what happened, one row per item, newest first, by day: ✓ done, ⇢ moved (from → to), + added, × removed
function recentView() {
  if (!recentCache || Date.now() - (recentCache.at || 0) > 60000) { if (!recentCache?.loading) { recentCache = { ...(recentCache || {}), loading: true }; loadRecent(); } }
  const events = [];
  for (const it of recentCache?.items || []) {
    const who = sourceOf(it.msg), at = it.at, adds = [], rems = [];
    for (const c of it.changes) for (const [k, t] of c.lines) {
      if (k === '+') adds.push({ t, p: c.path }); else if (k === '−') rems.push({ t, p: c.path });
      else events.push({ kind: 'done', text: t, path: c.path, where: title(c.path), href: fileHref(c.path), at, who });
    }
    // the same item gone from one list and new in another was moved
    for (const a of adds) {
      const same = (x) => x.t === a.t || (a.t.length > 3 && x.t.toLowerCase().endsWith(a.t.toLowerCase()));
      const r = rems.find((x) => !x.used && x.p !== a.p && same(x));
      if (r) { r.used = true; events.push({ kind: 'move', text: a.t, path: a.p, where: `${title(r.p)} → ${title(a.p)}`, href: fileHref(a.p), at, who }); }
      else if (a.p.startsWith('attachments/')) events.push({ kind: 'add', text: /Sketch /.test(a.t) ? 'A drawing' : a.t, where: 'attachments', at, who });
      else events.push({ kind: 'add', text: a.t, path: a.p, where: title(a.p), href: fileHref(a.p), at, who });
    }
    for (const r of rems) if (!r.used) events.push({ kind: 'remove', text: r.t, path: r.p, where: title(r.p), href: fileHref(r.p), at, who });
  }
  const days = new Map(), seen = new Set();
  for (const e of events) {
    const d = iso(new Date(e.at)), k = d + '|' + e.text.toLowerCase();
    if (seen.has(k)) continue;  // newest first: an item moved twice in a day shows where it ended up
    seen.add(k); (days.get(d) || days.set(d, []).get(d)).push(e);
  }
  const time = (d) => new Date(d).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const icon = { done: h('i', { class: 'icon-tick' }), move: '⇢', add: '+', remove: '×' };
  const KINDS = [['done', '✓'], ['move', '⇢'], ['add', '+'], ['remove', '×']];
  return h('div', { class: 'page recent-page' },
    pageHead('Lab', 'Recent', recentCache?.loading ? 'Loading…' : ''),
    recentCache?.error && h('p', { class: 'empty-note' }, recentCache.error),
    [...days].map(([d, es]) => h('section', { class: 'rc-day' },
      h('div', { class: 'day-head' }, h('span', { class: 'label' }, dayLabel(d)),
        h('span', { class: 'rc-counts' }, KINDS.map(([k, sym]) => { const n = es.filter((e) => e.kind === k).length; return n ? h('span', { class: 'rc-count rc-' + k }, `${sym} ${n}`) : null; }))),
      [...es.reduce((m, e) => m.set(e.where, [...(m.get(e.where) || []), e]), new Map())].map(([where, rows]) => h('div', { class: 'rc-group wk-box' },
        rows[0].href ? h('a', { class: 'rc-where', href: rows[0].href }, where) : h('div', { class: 'rc-where' }, where),
        rows.map((e, i) => {
          // as the task is now in its list (Levin, 10 Nov 2026): a done one's tick unticks it (and ticks it again);
          // a tap on the text opens the task's details; anything else (a log line, a task no longer there) links to its list
          const it = e.path && liveItem(e.path, e.text, e.kind === 'done'), done = it && itemDone(e.path, it);
          const meta = (() => { const m = (x) => [time(x.at), x.who !== 'You' ? x.who : ''].filter(Boolean).join(' · ');
            return (!i || m(rows[i - 1]) !== m(e)) && h('span', { class: 'rc-meta' }, m(e)); })();
          const inner = [h('span', { class: 'rc-text', html: renderInline(vault, e.text) }), meta];
          return h('div', { class: 'rc rc-' + e.kind },
            e.kind === 'done' && it?.checkbox
              ? h('button', { class: 'rc-check', role: 'checkbox', 'aria-checked': String(!!done), 'aria-label': done ? 'Mark not done' : 'Mark done',
                  onclick: () => withUndo(done ? 'Not done' : 'Done', [e.path], () => update(e.path, (t) => toggleLive(t, e.path, e.text, done))) },
                  h('span', { class: 'rc-icon' }, done ? h('i', { class: 'icon-tick' }) : ''))
              : h('span', { class: 'rc-icon', 'aria-label': e.kind }, e.kind === 'done' ? h('i', { class: 'icon-tick' }) : icon[e.kind]),
            it?.checkbox ? h('button', { class: 'rc-main', onclick: () => openTaskSheet(e.path, it) }, inner)
              : e.href ? h('a', { class: 'rc-main', href: e.href }, inner) : h('span', { class: 'rc-main' }, inner));
        }))))));
}
// the task a Recent row names, found in its list as it is now: by its text (markers such as ⏰ or 🔁 left out), sub-tasks
// too; for a done row a ticked one first, as a repeating task leaves an open copy with the same text when ticked
function liveItemIn(content, text, wantDone, path) {
  const want = (md.parseItemLine('- ' + text)?.text || text).trim(), all = [];
  const walk = (nodes) => { for (const n of nodes) if (n.kind !== 'md') { all.push(n); walk(n.children || []); } };
  walk(md.parseList(content || ''));
  const same = all.filter((n) => n.text.trim() === want);
  return same.find((n) => itemDone(path, n) === wantDone) || same[0] || null;
}
const liveItem = (path, text, wantDone) => (/\.md$/i.test(path) && vault.exists(path) ? liveItemIn(vault.read(path), text, wantDone, path) : null);
// a daily is done only for the day it was ticked (it opens again the next day)
const itemDone = (path, n) => !!n.checked && (path !== DAILIES || n.done === iso(new Date()));
function toggleLive(t, path, text, done) {
  const f = liveItemIn(t, text, done, path); if (!f || itemDone(path, f) !== done) return t;
  if (path === DAILIES) return md.setItemFields(t, f.line, done ? { checked: false, done: null } : { checked: true, done: iso(new Date()) });
  return md.toggleItem(t, f.line);
}

// ---------- Today: the board ----------
// the home page is the Lab, with the Filer in it (Levin, 8 Nov 2026)
const todayView = () => labView();

// a ticked row falls away (tick, strike, fade, fold), as in Google Tasks; then the change is saved, with Undo
function fallAway(row, run) {
  if (!row || matchMedia('(prefers-reduced-motion: reduce)').matches) { run(); return; }
  row.classList.add('completing');
  setTimeout(() => { row.style.height = `${row.offsetHeight}px`; void row.offsetHeight; row.classList.add('collapsing'); }, 360);
  // ticked quickly one after the other, the second row came back whole and unticked when the page was redrawn for the first
  // (22 Dec 2026): the page waits until the last of them is written
  leaving++;
  setTimeout(() => {
    try { run(); } finally {
      leaving--;
      setTimeout(() => { if (stale && !leaving && !drag && !editingInMain()) { stale = false; renderMain(); } }, 40);
    }
  }, 600);
}
function checkbox(checked, onclick, plain = false) {
  const born = performance.now(); let falling = false, ticked = false;  // (a second tap while the ticked row falls away does nothing)
  return h('button', { class: 'check' + (checked ? ' on' : '') + (plain ? ' plain' : ''), 'aria-label': checked ? 'Mark not done' : 'Mark done', role: 'checkbox', 'aria-checked': String(checked),
    onclick: (e) => {
      const b = e.bounce;
      if (falling || (b && (ticked || (b[3] < born && document.elementFromPoint(b[1], b[2])?.closest('.check') === e.currentTarget)))) return;
      ticked = true;
      if (checked) { onclick(e); return; }
      const btn = e.currentTarget;
      falling = true; btn.classList.add('on'); btn.setAttribute('aria-checked', 'true');
      // ticking again toggles back, so Undo is the same action once more
      // the row that falls away is the tick's own: a sub-task on Today and Week is a .task-sub inside its task's row, and
      // without it in this list its whole parent fell away and came back (Levin, 3 Dec 2026: "it ticks off the upper level
      // task as well, although it then seems to be put back")
      fallAway(btn.closest('.task-sub, .ts-sub, .item, .task-row, .card'), () => { falling = false; onclick(e); toast('Done', undoLast); });
    } });
}

// ---------- file views ----------
function fileView(path) {
  const text = vault.read(path) ?? (path === JOURNAL ? NEW_JOURNAL : null);
  if (text == null) return h('div', { class: 'page' }, pageHead('', 'Not found'), h('p', { class: 'meta' }, path));
  if (freshCount(path)) seeLater('fresh', () => {  // opening a list counts as seeing what is new in it (after 2 s)
    ui.seenFiled = [...new Set([...(ui.seenFiled || []), ...filedFresh(path).map((e) => e.key)])];
  });
  const type = md.fileType(path, text);
  const body = ui.editing === path ? editorView(path, text)
    : path === DAILIES ? dailiesView()
    : path === THISWEEK ? weekView(path, text)
    : path === JOURNAL ? [journalBox(), noteView(path, text)]
    : type === 'list' ? listView(path, text)
    : path === SAUNA ? saunaView(path, text)
    : COLL[path] ? collView(path, text)
    : type === 'tracker' ? trackerView(path, text)
    : noteView(path, text);
  // Edit (Done while editing) sits beside the note's Index, on one line under the title, not far off at the title's
  // right (Levin, 29 Nov 2026: "the edit button should be next to index, currently the vertical and horizontal spacing
  // of it is horrendous (for all tabs)")
  const edit = vault.exists(path) && (type === 'note' || ui.editing === path)
    && h('button', { class: 'edit-btn' + (ui.editing === path ? ' on' : ''), onclick: () => { ui.editing = ui.editing === path ? null : path; renderMain(); } }, ui.editing === path ? 'Done' : 'Edit');
  return h('div', { class: `page ${type}-page${path === JOURNAL ? ' journal-page' : ''}` },
    pageHead([RULES, PEOPLE].includes(path) || area(path) === 'lab' ? 'Lab' : area(path) === 'planner' ? 'Planner' : section(path) || 'Vault', title(path), ''),
    edit && noteTools(body, edit), body, path !== RULES && vault.exists(path) && fileActions(path, type));
}
// one row under the title: the note's Index (if it has one) and Edit beside it. The Index button stays where the note
// view put it (in a collection it shares a line with + New); Edit joins it there. Returns the row when there is no Index.
function noteTools(body, edit) {
  const idx = [body].flat().map((el) => el instanceof Element && (el.matches('.note-index') ? el : el.querySelector('.note-index'))).find(Boolean);
  if (!idx) return h('div', { class: 'note-tools' }, edit);
  const row = h('div', { class: 'note-tools' });
  idx.replaceWith(row);
  row.append(idx, edit);
  return null;
}

function fileActions(path, type) {
  return h('footer', { class: 'file-actions-one' }, h('button', { class: 'more', 'aria-label': 'More for this page', title: 'More', onclick: () => openFileSheet(path, type) }, '···'));
}
function openFileSheet(path, type) {
  $('.sheet-back')?.remove();
  const close = () => back.remove();
  const act = (label, fn, cls = '') => h('button', { class: 'sheet-item ' + cls, onclick: () => { close(); fn(); } }, label);
  const back = h('div', { class: 'sheet-back', onclick: (e) => { if (e.target === back) close(); } },
    h('div', { class: 'sheet', role: 'dialog', 'aria-label': title(path) },
      type === 'list' && md.parseList(vault.read(path) || '').some((x) => x.kind === 'item' && x.checked) && act('Clear completed', () => { if (confirm(`Clear the ticked items in “${title(path)}”?`)) withUndo('Cleared', [path], () => clearCompleted(path)); }),
      type === 'list' && act('Select several', () => { (ui.selecting ||= {})[path] = true; (ui.selected ||= {})[path] = {}; renderMain(); scrollTo({ top: 0, behavior: 'smooth' }); }),
      type === 'list' && act('Sort one by one', () => { location.hash = `#/sort/${encodeURIComponent(path)}`; }),
      type !== 'note' && act('Edit as text', () => { ui.editing = path; renderMain(); }),
      act('Rename', () => renameFile(path)),
      type === 'list' && act(area(path) === 'planner' ? 'Move to Lists' : 'Move to Planner', () => setArea(path, area(path) === 'planner' ? 'lists' : 'planner')),
      [...SECTIONS, 'Archive'].filter((x) => x !== section(path)).map((x) => act(`Move to ${x === 'Notes' ? 'Collections' : x}`, async () => {
        try { const to = `${x}/${path.split('/').pop()}`; await vault.rename(path, to); location.hash = fileHref(to); } catch (e) { alert(e.message); }
      })),
      act('Delete', async () => { if (!confirm(`Delete “${title(path)}”? It stays in the repository history.`)) return; await vault.remove(path); location.hash = '#/'; }, 'danger')));
  document.body.append(back);
}

function editorView(path, text) {
  let timer;
  const ta = h('textarea', { class: 'editor', spellcheck: true, value: text,
    oninput: (e) => { clearTimeout(timer); const v = e.target.value; timer = setTimeout(() => vault.write(path, v), 500); },
    onblur: (e) => { clearTimeout(timer); vault.write(path, e.target.value); } });
  ta.value = text;
  requestAnimationFrame(() => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; });
  ta.addEventListener('input', () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; });
  return ta;
}

// a note reads as formatted text and is edited as formatted text, one block (paragraph, heading, list) at a time;
// only an edited block is turned back into Markdown, so the rest of the file stays exactly as written.
// "Edit" shows the Markdown itself; tables and code are edited there.
const EDITABLE = new Set(['paragraph', 'heading', 'list', 'blockquote']);
// ── Log entries (Levin, 15 Nov 2026: "it's so difficult to properly edit and format in them"). The Event Log, the Quote
// Log and the Polaroid Log: a tap on an entry opens a small sheet with plain fields; "+ New entry" opens an empty one.
// Only that entry's lines change in the file (found again by their exact text when saving); the number, the brackets,
// the dashes and the indents are written for you. An entry in a shape the fields can't hold exactly opens as its text.
const LOGS = { 'Notes/Event Log.md': 'event', 'Notes/Quotes.md': 'quote', 'Notes/Polaroid Log.md': 'polaroid' };
const DAY_RE = /^(\d{2}\.\d{2}\.\d{4}|n\.d\.)$/;
const todayDots = () => { const d = new Date(); return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`; };
const LOG_FMT = {
  event: {
    entries(text) {
      return [...text.matchAll(/^- (\d+)\\\. [^\n]*(?:\n(?:\t| {2,})[^\n]*)*/gm)].map((m) => {
        const raw = m[0], lines = raw.split('\n'), head = lines[0].match(/^- (\d+)\\\. (?:\[([^\]]*)\] )?(.*)$/);
        const e = { raw, id: m[1], num: +m[1] };
        if (!head) return e;
        const inside = head[2] ?? null, cut = inside === null ? -1 : inside.indexOf(', ');
        e.day = inside === null ? '' : cut < 0 ? inside : inside.slice(0, cut);
        e.place = cut < 0 ? '' : inside.slice(cut + 2);
        e.text = head[3];
        // (lines under it typed with spaces, as the phone did, are read as lines too; a save writes them with a tab)
        e.lines = lines.slice(1).map((l) => l.match(/^(?:\t| {2,})- (.*)$/)?.[1]);
        if (e.lines.some((x) => x == null) || (inside !== null && !DAY_RE.test(e.day))) return e;
        e.ok = this.write({ ...e, lines: [] }) === lines[0];
        return e;
      });
    },
    write: (e) => [`- ${e.num}\\. ${e.day || e.place ? `[${[e.day, e.place].filter(Boolean).join(', ')}] ` : ''}${e.text}`, ...e.lines.filter((x) => x.trim()).map((x) => `\t- ${x}`)].join('\n'),
    blank: () => ({ day: todayDots(), place: '', text: '', lines: [] }),
    // newest on top: a new entry goes before the highest one
    add(text, e) {
      const all = this.entries(text), top = all.reduce((a, b) => (b.num > (a?.num ?? -1) ? b : a), null);
      const out = this.write({ ...e, num: (top?.num ?? 0) + 1 });
      if (!top) return text.replace(/\s*$/, '') + '\n\n' + out + '\n';
      const at = text.indexOf(top.raw);
      return text.slice(0, at) + out + '\n' + text.slice(at);
    },
  },
  quote: {
    entries(text) {
      return [...text.matchAll(/^### (\d+)\. ([^\n]*)\n([\s\S]*?)(?=^### |(?![\s\S]))/gm)].map((m) => {
        const raw = m[0], e = { raw, id: m[1], num: +m[1], author: m[2] };
        const body = m[3].replace(/^\n/, '').replace(/\s*$/, ''), tail = raw.match(/\s*$/)[0];
        const lines = body.split('\n'), last = lines.at(-1) || '', dash = last.match(/^([—―–]) (.*)$/);
        if (!dash || !body.startsWith(lines[0]) || m[3][0] !== '\n') return e;
        e.dash = dash[1]; e.quote = lines.slice(0, -1).join('\n'); e.tail = tail;
        const by = dash[2];
        if (!by.startsWith(e.author)) return e;
        const rest = by.slice(e.author.length), src = rest.match(/^ \((.*)\)$/);
        if (rest && !src) return e;
        e.source = src ? src[1] : '';
        e.ok = this.write(e) === raw;
        return e;
      });
    },
    write: (e) => `### ${e.num}. ${e.author}\n\n${e.quote}\n${e.dash || '—'} ${e.author}${e.source ? ` (${e.source})` : ''}${e.tail ?? '\n'}`,
    blank: () => ({ author: '', quote: '', source: '' }),
    // the Index line: "12. [[#12. Name|Name — first words…]]"
    indexLine(e) {
      const words = e.quote.replace(/\s+/g, ' ').trim().split(' ');
      return `${e.num}. [[#${e.num}. ${e.author}|${e.author} — ${words.slice(0, 8).join(' ')}${words.length > 8 ? '…' : ''}]]`;
    },
    add(text, e) {
      const num = Math.max(0, ...this.entries(text).map((x) => x.num)) + 1;
      const q = /^["“„‚'«]|^Inspired by/.test(e.quote.trim()) ? e.quote.trim() : `“${e.quote.trim()}”`;
      const entry = { ...e, num, quote: q, dash: '—', tail: '\n' };
      let t = text.replace(/\s*$/, '') + '\n\n' + this.write(entry);
      const idx = [...t.matchAll(/^\d+\. \[\[#[^\n]*$/gm)].at(-1);
      if (idx) t = t.slice(0, idx.index + idx[0].length) + '\n' + this.indexLine(entry) + t.slice(idx.index + idx[0].length);
      return t;
    },
    // an edit or a delete keeps the Index line in step
    after(text, old, e) {
      const re = new RegExp(`^${old.num}\\. \\[\\[#${old.num}\\. [^\\n]*$`, 'm');
      if (!re.test(text)) return text;
      return e ? text.replace(re, this.indexLine(e)) : text.replace(new RegExp(re.source + '\\n?', 'm'), '');
    },
  },
  polaroid: {
    entries(text) {
      const heads = [...text.matchAll(/^## (.+)$/gm)];
      return [...text.matchAll(/^- #(R?)(\d+): ([^\n]*)(?:\n\t[^\n]*)*/gm)].map((m) => {
        const raw = m[0], lines = raw.split('\n'), head = m[3].match(/^(.+?), shot by (.*)$/);
        const e = { raw, id: m[1] + m[2], r: !!m[1], num: +m[2], section: heads.filter((x) => x.index < m.index).at(-1)?.[1] || '' };
        if (!head) return e;
        e.day = head[1]; e.by = head[2]; e.lines = lines.slice(1).map((l) => l.replace(/^\t/, ''));
        e.ok = DAY_RE.test(e.day) && this.write(e) === raw;
        return e;
      });
    },
    write: (e) => [`- #${e.r ? 'R' : ''}${e.num}: ${e.day}, shot by ${e.by}`, ...e.lines.filter((x) => x.trim()).map((x) => `\t${x}`)].join('\n'),
    blank: (text) => ({ day: todayDots(), by: 'Levin', lines: [], r: false, section: [...text.matchAll(/^## (.+)$/gm)][0]?.[1] || '' }),
    // after the highest of its kind (normal or R) in its section
    add(text, e) {
      const same = this.entries(text).filter((x) => x.section === e.section && x.r === e.r);
      const out = this.write({ ...e, num: Math.max(0, ...same.map((x) => x.num)) + 1 });
      const last = same.reduce((a, b) => (b.num > (a?.num ?? -1) ? b : a), null);
      if (last) { const at = text.indexOf(last.raw) + last.raw.length; return text.slice(0, at) + '\n' + out + text.slice(at); }
      const h2 = text.match(new RegExp(`^## ${e.section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
      if (!h2) return text;
      const at = h2.index + h2[0].length;
      return text.slice(0, at) + '\n\n' + out + text.slice(at);
    },
  },
};
// one entry's lines replaced (or removed) in the file as it is now; nothing is written if they can't be found exactly once
function logReplace(path, kind, old, next) {
  let ok = false;
  update(path, (t) => {
    const at = t.indexOf(old.raw);
    if (at < 0 || t.indexOf(old.raw, at + 1) >= 0) return t;
    ok = true;
    // (a removed entry takes its line break with it; a quote's own blank lines are part of it)
    const before = t.slice(0, at), after = t.slice(at + old.raw.length);
    // (the last quote removed: the blank line before it goes too)
    const out = next != null ? before + next + after : kind === 'quote' ? (after.trim() ? before + after : before.replace(/\n+$/, '\n') + after) : before + after.replace(/^\n/, '');
    return LOG_FMT[kind].after ? LOG_FMT[kind].after(out, old, next == null ? null : { ...old, ...LOG_FMT[kind].entries(out).find((x) => x.num === old.num) }) : out;
  });
  if (!ok) toast('This entry changed meanwhile. Nothing was saved.');
  return ok;
}
// the sheet for one entry (old) or a new one
// seed (a card filed into a log by hand, 17 Dec 2026): its text fills the fields; saving writes the entry and runs seed.done
function openLogEntry(path, kind, old = null, seed = null) {
  $('.sheet-back')?.remove();
  const F = LOG_FMT[kind], text = vault.read(path) || '';
  const raw = old && !old.ok;  // a shape the fields can't hold: its text, as it is in the file
  const e = old ? { ...old, lines: [...(old.lines || [])] } : { ...F.blank(text), ...(seed?.fields || {}) };
  const close = () => back.remove();
  let dirty = !!seed;  // (nothing is written unless something was changed)
  const field = (label, value, set, opts = {}) => {
    const el = h(opts.area ? 'textarea' : 'input', { class: 'log-field' + (opts.big ? ' big' : ''), rows: opts.area ? 1 : undefined, value, placeholder: label, 'aria-label': label, spellcheck: !opts.plain,
      oninput: (ev) => { set(ev.target.value); dirty = true; if (opts.area) grow(ev.target); } });
    el.value = value;
    return el;
  };
  const body = h('div', { class: 'log-body' });
  const draw = () => {
    const kids = [];
    if (raw) {
      kids.push(h('p', { class: 'log-note' }, 'This entry has a form the fields cannot show. Edit its text here.'),
        field('Entry', e.raw, (v) => { e.rawNew = v; }, { area: true, plain: true }));
    } else if (kind === 'event') {
      kids.push(h('div', { class: 'log-row' }, field('Day', e.day, (v) => { e.day = v; }, { plain: true }), field('Circumstances (optional)', e.place, (v) => { e.place = v; })),
        field('What happened, who said what', e.text, (v) => { e.text = v; }, { area: true, big: true }));
    } else if (kind === 'quote') {
      kids.push(field('The quote', e.quote, (v) => { e.quote = v; }, { area: true, big: true }),
        h('div', { class: 'log-row' }, field('Who', e.author, (v) => { e.author = v; }), field('Source (optional)', e.source, (v) => { e.source = v; })));
    } else {
      const sections = [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
      if (!old) kids.push(h('div', { class: 'quick-chips' }, sections.map((s) => h('button', { type: 'button', class: 'chip' + (e.section === s ? ' on' : ''), onclick: () => { e.section = s; dirty = true; draw(); } }, s)),
        h('button', { type: 'button', class: 'chip' + (e.r ? ' on' : ''), onclick: () => { e.r = !e.r; dirty = true; draw(); } }, 'R-shot')));
      kids.push(h('div', { class: 'log-row' }, field('Day', e.day, (v) => { e.day = v; }, { plain: true }), field('Shot by', e.by, (v) => { e.by = v; })));
    }
    // the lines under it: a., b. in the Event Log, the description of a polaroid
    if (!raw && kind !== 'quote') {
      kids.push(h('div', { class: 'log-lines' },
        e.lines.map((l, i) => h('div', { class: 'log-line' }, h('span', { class: 'log-letter' }, kind === 'event' ? String.fromCharCode(97 + i) + '.' : ''),
          field(kind === 'event' ? 'Line' : 'Description', l, (v) => { e.lines[i] = v; }, { area: true }))),
        h('button', { type: 'button', class: 'link log-add', onclick: () => { e.lines.push(''); dirty = true; draw(); toNewLine(body); } },
          kind === 'event' ? '+ Add a line under it' : '+ Add a description line')));
    }
    // (redrawn while open, after a line is moved, removed or added: the fields get their height at once and the list
    // stays where it was scrolled to, 18 Dec 2026; before, each redraw jumped back to the top)
    const top = body.scrollTop;
    body.replaceChildren(...kids);
    if (body.isConnected) { body.querySelectorAll('textarea').forEach(grow); body.scrollTop = top; }
    requestAnimationFrame(() => body.querySelectorAll('textarea').forEach(grow));
  };
  const save = () => {
    document.activeElement?.blur?.();
    if (raw) { if (e.rawNew != null && e.rawNew !== old.raw) logReplace(path, kind, old, e.rawNew.replace(/\s*$/, '')); close(); return; }
    const main = kind === 'event' ? e.text : kind === 'quote' ? e.quote : e.by;
    if (!main.trim()) { close(); return; }
    // a quote filed from a card needs its author: the heading and the Index line are built from it
    if (seed && kind === 'quote' && !e.author.trim()) { toast('Add who said it'); body.querySelectorAll('.log-field')[1]?.focus(); return; }
    if (old) { const next = F.write({ ...old, ...e }); if (dirty && next !== old.raw) logReplace(path, kind, old, next); }
    else if (seed) withUndo(`Filed in ${title(path)}`, [path, seed.from], () => { update(path, (t) => F.add(t, e)); seed.done(); });
    else { update(path, (t) => F.add(t, e)); if (kind === 'quote') { pendingFind = e.quote.trim().split(/\s+/).slice(0, 4).join(' ').replace(/^["“„‚'«]/, '').toLowerCase(); setTimeout(jumpToFound, 120); } }
    close();
  };
  const back = h('div', { class: 'sheet-back', onclick: (ev) => { if (ev.target === back) save(); } },
    h('div', { class: 'sheet log-sheet', role: 'dialog', 'aria-label': old ? 'Entry' : 'New entry' },
      h('div', { class: 'log-head' }, old ? (kind === 'polaroid' ? `#${old.id}` : `No. ${old.num}`) : 'New entry'),
      body,
      h('div', { class: 'ts-bar' },
        old && h('button', { type: 'button', class: 'ts-btn danger', 'aria-label': 'Delete', title: 'Delete', onclick: () => { close(); withUndo('Deleted', [path], () => logReplace(path, kind, old, null)); } }, '⌫'),
        // one button, as in a task's sheet: what was typed is kept, back to the page
        h('button', { type: 'button', class: 'send', 'aria-label': 'Save and go back', title: 'Save and go back', onclick: save }, h('span', { class: 'pg-icon', 'aria-hidden': 'true', html: pix(ICONS.enter) })))));
  draw();
  document.body.append(back);
  // its height stays as it opened while lines are added; the fields scroll inside (Levin: sheets never jump)
  requestAnimationFrame(() => { const sh = $('.log-sheet', back); if (sh && isMobile()) sh.style.height = sh.getBoundingClientRect().height + 'px'; if (!old) $('.log-field.big, .log-field', back)?.focus(); });
}
// the page of a log: read as before, but not typed into; a tap on an entry opens its sheet (links still open)
function logPage(path, el, out) {
  const kind = LOGS[path];
  el.querySelectorAll('[contenteditable]').forEach((b) => { b.contentEditable = 'false'; });
  el.querySelectorAll('.blk-new').forEach((b) => b.remove());
  el.classList.add('log-page');
  el.addEventListener('click', (ev) => {
    if (ev.target.closest('a, button, input')) return;
    const all = LOG_FMT[kind].entries(vault.read(path) || '');
    let entry = null;
    if (kind === 'quote') {
      let blk = ev.target.closest('.blk');
      while (blk && !blk.querySelector(':scope > h3')) blk = blk.previousElementSibling;
      const n = blk?.querySelector('h3')?.textContent.match(/^(\d+)\./)?.[1];
      entry = n && all.find((x) => x.id === n);
    } else {
      let li = ev.target.closest('li');
      while (li?.parentElement?.closest('li')) li = li.parentElement.closest('li');
      const t = li?.textContent.trim() || '';
      if (kind === 'event') { const n = t.match(/^(\d+)\./)?.[1] || li?.getAttribute('value'); entry = n && all.find((x) => x.id === String(n)); }
      else {
        const id = t.match(/^#(R?\d+):/)?.[1];
        let blk = li?.closest('.blk');
        while (blk && !blk.querySelector(':scope > h2')) blk = blk.previousElementSibling;
        const sec = blk?.querySelector('h2')?.textContent.trim();
        entry = id && all.find((x) => x.id === id && (!sec || x.section === sec));
      }
    }
    if (entry) openLogEntry(path, kind, entry);
  });
  return out;
}

// ── a picture full screen, to look at closely (Levin, 8 Dec 2026: "one can click on the picture and then zoom in,
// especially on the phone. I want to be able to use touch to zoom in to these pictures, but make such that none of the
// other functionalities break"). Two fingers pinch it larger or smaller and move it; one finger moves it once it is
// larger; a double tap zooms in at that place, or back out. Not zoomed in, a pull up or down, a tap beside the picture or
// the × closes it. On the Mac: a click zooms in at that place (or back out), drag to move, the trackpad's pinch, the
// scroll wheel or the arrow keys move it, + − 0, Escape closes. Its touches never reach the page's own swipes (≡, the
// next page, pull to sync), its keys never reach the page's shortcuts, and the page behind stays where it was.
function openZoom(img) {
  $('.zoom-view')?.remove();
  const pic = h('img', { class: 'zoom-pic', src: img.currentSrc || img.src, alt: img.alt || '', draggable: 'false' });
  const shut = h('button', { type: 'button', class: 'zoom-x', 'aria-label': 'Close', title: 'Close (Esc)', onclick: () => close() },
    h('span', { class: 'pg-icon', 'aria-hidden': 'true', html: pix(ICONS.close) }));
  const view = h('div', { class: 'zoom-view', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Picture' }, pic, shut);
  // the picture's size when it just fits (w0 × h0), how many times larger it is now (s), where its top left corner is (x, y);
  // drawn at its real size, not stretched by a transform, so it stays sharp however far in it goes
  let W = 0, H = 0, w0 = 0, h0 = 0, maxS = 4, s = 1, x = 0, y = 0, closed = false;
  const draw = () => { pic.style.width = `${w0 * s}px`; pic.style.height = `${h0 * s}px`; pic.style.transform = `translate(${x}px, ${y}px)`; view.classList.toggle('zoomed', s > 1.01); };
  const fit = () => {
    W = view.clientWidth; H = view.clientHeight;
    const pad = isMobile() ? 0 : 32, nw = pic.naturalWidth || 1, nh = pic.naturalHeight || 1, k = Math.min((W - 2 * pad) / nw, (H - 2 * pad) / nh);
    w0 = nw * k; h0 = nh * k;
    maxS = Math.max(4, Math.min(12, (2 * nw) / w0));  // in to twice the picture's own pixels, 4× at least
    s = 1; x = (W - w0) / 2; y = (H - h0) / 2;
    draw();
  };
  // kept on the screen: smaller than the screen, it stays in the middle; larger, no edge comes away from the screen's edge
  const hold = () => {
    const sw = w0 * s, sh = h0 * s;
    x = sw <= W ? (W - sw) / 2 : Math.min(0, Math.max(W - sw, x));
    y = sh <= H ? (H - sh) / 2 : Math.min(0, Math.max(H - sh, y));
  };
  // larger or smaller, the point (fx, fy) of the screen staying where it is
  const zoomAt = (ns, fx, fy, from = { s, x, y }) => { x = fx - ((fx - from.x) * ns) / from.s; y = fy - ((fy - from.y) * ns) / from.s; s = ns; };
  const glide = () => { pic.classList.add('glide'); draw(); clearTimeout(glide.t); glide.t = setTimeout(() => pic.classList.remove('glide'), 240); };
  const settle = (fx = W / 2, fy = H / 2) => { if (s < 1) zoomAt(1, fx, fy); else if (s > maxS) zoomAt(maxS, fx, fy); hold(); glide(); };
  const toggle = (fx, fy) => { if (s > 1.01) s = 1; else zoomAt(Math.min(maxS, 2.5), fx, fy); hold(); glide(); };
  const inPic = (px, py) => { const r = pic.getBoundingClientRect(); return px >= r.left && px <= r.right && py >= r.top && py <= r.bottom; };
  // fingers and the mouse, as pointers: one moves it, two pinch it (the point between them stays under them)
  const pts = new Map();
  let g = null, lm = null, moved = false, pull = 0, last = null, tapT = null;
  const mid = () => { const [a, b] = [...pts.values()]; return b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 } : { x: a.x, y: a.y, d: 1 }; };
  const start = () => { const m = mid(); g = { s, x, y, mx: m.x, my: m.y, d: m.d }; lm = m; };
  view.addEventListener('pointerdown', (e) => {
    if (closed || e.target.closest('.zoom-x') || (e.pointerType === 'mouse' && e.button !== 0)) return;
    view.setPointerCapture?.(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) { moved = false; pull = 0; }
    start();
  });
  view.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId);
    if (closed || !p) return;
    p.x = e.clientX; p.y = e.clientY;
    const m = lm = mid();
    if (pts.size > 1) {
      moved = true; pull = 0; view.style.removeProperty('--a');
      const ns = Math.min(maxS * 1.5, Math.max(0.5, (g.s * m.d) / g.d));
      x = m.x - ((g.mx - g.x) * ns) / g.s; y = m.y - ((g.my - g.y) * ns) / g.s; s = ns;
      draw(); return;
    }
    const dx = m.x - g.mx, dy = m.y - g.my;
    if (!moved && Math.hypot(dx, dy) < 8) return;
    moved = true;
    if (s > 1.01) { x = g.x + dx; y = g.y + dy; hold(); draw(); return; }
    // not zoomed in, a finger pulls it up or down and the dark behind it fades; let go far enough, it closes
    if (e.pointerType === 'mouse') return;
    pull = dy; x = g.x; y = g.y + dy; draw();
    view.style.setProperty('--a', String(Math.max(0.3, 1 - Math.abs(dy) / 400)));
  });
  const up = (e) => {
    if (closed || !pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (pts.size) { start(); return; }  // one finger of two lifted: the other goes on moving it
    const cancel = e.type === 'pointercancel';
    if (pull) { const p = pull; pull = 0; if (!cancel && Math.abs(p) > 90) return close(p); view.style.removeProperty('--a'); return settle(); }
    if (moved || cancel) return settle(lm?.x, lm?.y);
    // a click: zooms in there (or back out); beside the picture, not zoomed in, it closes
    const px = e.clientX, py = e.clientY;
    if (e.pointerType === 'mouse') { if (s > 1.01 || inPic(px, py)) toggle(px, py); else close(); return; }
    // a tap: two in a row zoom in there (or back out); one beside the picture, not zoomed in, closes it once no second follows
    clearTimeout(tapT);
    if (last && e.timeStamp - last.t < 320 && Math.hypot(px - last.x, py - last.y) < 40) { last = null; toggle(px, py); return; }
    last = { t: e.timeStamp, x: px, y: py };
    if (s <= 1.01 && !inPic(px, py)) tapT = setTimeout(() => close(), 320);
  };
  view.addEventListener('pointerup', up);
  view.addEventListener('pointercancel', up);
  // its touches stay its own: the page's swipes, pull to sync and the phone's own zoom and scrolling never see them (and a
  // tap on it makes no click that could fall through to the page once it is gone); the × keeps its own tap
  for (const t of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) view.addEventListener(t, (e) => {
    e.stopPropagation();
    if ((t === 'touchstart' || t === 'touchmove') && !e.target.closest('.zoom-x')) e.preventDefault();
  }, { passive: false });
  // Safari's own pinch: on the Mac's trackpad it zooms (on the iPhone the fingers above do, as pointers)
  let gs = null;
  view.addEventListener('gesturestart', (e) => { e.preventDefault(); gs = pts.size || closed ? null : { s, x, y, fx: e.clientX ?? W / 2, fy: e.clientY ?? H / 2 }; });
  view.addEventListener('gesturechange', (e) => { e.preventDefault(); if (!gs || pts.size) return; zoomAt(Math.min(maxS * 1.5, Math.max(0.5, gs.s * e.scale)), gs.fx, gs.fy, gs); draw(); });
  view.addEventListener('gestureend', (e) => { e.preventDefault(); if (gs && !pts.size) settle(gs.fx, gs.fy); gs = null; });
  // the Mac: a pinch on the trackpad (Chrome sends it as the wheel with Ctrl) zooms; the wheel moves it once zoomed in
  view.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (closed) return;
    if (e.ctrlKey) { if (gs) return; zoomAt(Math.min(maxS, Math.max(1, s * Math.exp(-e.deltaY * 0.01))), e.clientX, e.clientY); hold(); draw(); return; }
    if (s > 1.01) { x -= e.deltaX; y -= e.deltaY; hold(); draw(); }
  }, { passive: false });
  const onKey = (e) => {
    e.stopPropagation();  // (N, T, W, L, / and the rest do nothing behind it)
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key, step = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] }[k];
    if (k === 'Escape') { e.preventDefault(); close(); }
    else if (k === '+' || k === '=') { e.preventDefault(); zoomAt(Math.min(maxS, s * 1.5), W / 2, H / 2); hold(); glide(); }
    else if (k === '-') { e.preventDefault(); zoomAt(Math.max(1, s / 1.5), W / 2, H / 2); hold(); glide(); }
    else if (k === '0') { e.preventDefault(); s = 1; hold(); glide(); }
    else if (step) { e.preventDefault(); x += step[0]; y += step[1]; hold(); glide(); }
    else if (k === 'Tab' || ((k === ' ' || /^Page|^Home$|^End$/.test(k)) && e.target !== shut)) { e.preventDefault(); if (k === 'Tab') shut.focus(); }
  };
  const gone = () => { close(); view.remove(); };
  function close(p = 0) {
    if (closed) return;
    closed = true; clearTimeout(tapT);
    removeEventListener('keydown', onKey, true); removeEventListener('resize', fit); removeEventListener('hashchange', gone);
    if (p) { y += Math.sign(p) * H * 0.5; pic.classList.add('glide'); draw(); }
    view.classList.add('leaving');
    setTimeout(() => view.remove(), 200);
  }
  document.body.append(view);
  addEventListener('keydown', onKey, true); addEventListener('resize', fit); addEventListener('hashchange', gone);
  if (pic.complete && pic.naturalWidth) fit(); else pic.addEventListener('load', fit, { once: true });
  if (!TOUCH) shut.focus({ preventScroll: true });
}

// a new artwork in the Art Log (Levin, 16 Nov 2026): the fields every entry has (title, the series it belongs to, a
// detail, the year, the artist) and one or more pictures. It writes "### 131. “Title”, from the series *Series* (detail)
// (year) (Artist)", the pictures under it, and its line in the Index at the top, the way the entries already read.
const ART = 'Notes/Artworks.md';
// an entry of the Art Log read back into its fields: “Title”, from the series *Series* (detail) (year) (Artist), and
// whatever follows (a place, [video], a note) kept as it is; null when the heading is not in that form
const YEARISH = /^(ca\.\s*|c\.\s*|before\s+|after\s+)?\d{3,4}\b|^\d{1,2}(st|nd|rd|th)\s+century/i;
function parseArtHead(head) {
  const m = head.match(/^[“"]([^”"]*)[”"](.*)$/);
  if (!m) return null;
  let rest = m[2], series = '';
  const s = rest.match(/^, from the series \*([^*]+)\*/);
  if (s) { series = s[1]; rest = rest.slice(s[0].length); }
  const groups = [];
  let r = rest.trimStart();
  while (r.startsWith('(')) {
    let depth = 0, i = 0;
    for (; i < r.length; i++) { if (r[i] === '(') depth++; else if (r[i] === ')' && !--depth) break; }
    if (i >= r.length) return null;
    groups.push(r.slice(1, i)); r = r.slice(i + 1).trimStart();
  }
  const y = groups.findIndex((g) => YEARISH.test(g.trim()));
  if (y < 0 || y > 1 || !groups[y + 1]) return null;
  const extra = [...groups.slice(y + 2).map((g) => `(${g})`), r].filter(Boolean).join(' ').trim();
  return { title: m[1], series, detail: y === 1 ? groups[0] : '', year: groups[y], artist: groups[y + 1], extra };
}
const artHead = (a) => {
  const t0 = a.title.trim().replace(/^["“„]|["”“]$/g, '');
  return `“${t0}”${a.series.trim() ? `, from the series *${a.series.trim()}*` : ''}${a.detail.trim() ? ` (${a.detail.trim()})` : ''}${a.year.trim() ? ` (${a.year.trim()})` : ''}${a.artist.trim() ? ` (${a.artist.trim()})` : ''}${a.extra?.trim() ? ` ${a.extra.trim()}` : ''}`;
};
// its line in the Index at the top: the link goes to the whole heading, exactly as written; the words shown are title,
// year and artist, plain (no italic marks), without the note after them (Levin, 24 Nov 2026); notes are in round brackets, as square ones break the link
const artIndexLine = (n, head) => { const p = parseArtHead(head); return `${n}. [[#${n}. ${head}|${(p ? artHead({ ...p, extra: '' }) : head).replace(/\*/g, '')}]]`; };
// one artwork's place in the file: its heading line, the line after its block, its heading and its pictures
function artBlock(text, num) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`### ${num}. `));
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !/^#{1,3} /.test(lines[end])) end++;
  const head = lines[start].slice(`### ${num}. `.length);
  const pics = lines.slice(start + 1, end).map((l) => l.trim().match(/^!\[\[([^\]]+)\]\]$/)?.[1]).filter(Boolean);
  return { lines, start, end, head, pics };
}
// a new artwork, or one already in the Art Log (a tap on it): the same sheet, from the flame or from the entry
// (Levin, 24 Nov 2026: "when I click on an entry already added I want the same form ... so I can edit it, add more images")
function openArtNew(path, num = null) {
  $('.sheet-back')?.remove();
  let a;
  const was = num != null && artBlock(vault.read(path) || '', num);
  if (num != null) {
    if (!was) { toast('That entry is no longer there.'); return; }
    const p = parseArtHead(was.head);
    a = p ? { ...p } : { title: '', series: '', detail: '', year: '', artist: '', extra: '', raw: was.head };
    a.files = was.pics.map((name) => ({ name }));
  } else { a = drafts.art || { title: '', series: '', detail: '', year: '', artist: '', files: [] }; delete drafts.art; }
  const fresh = () => a.files.filter((f) => f.blob);
  const close = () => { fresh().forEach((f) => URL.revokeObjectURL(f.url)); back.remove(); };
  // closed without a title (a tap beside, Escape): what was typed and the pictures wait for the next time
  const keep = () => { if (num == null && (['title', 'series', 'detail', 'year', 'artist'].some((k) => a[k].trim()) || a.files.length)) drafts.art = a; back.remove(); };
  const body = h('div', { class: 'log-body' });
  const input = (label, key, cls = '') => { const el = h('input', { class: 'log-field ' + cls, value: a[key], placeholder: label, 'aria-label': label, oninput: (e) => { a[key] = e.target.value; } }); el.value = a[key]; return el; };
  const picker = h('input', { type: 'file', accept: 'image/*', multiple: true, style: 'display:none', onchange: (e) => {
    for (const f of e.target.files) a.files.push({ blob: f, url: URL.createObjectURL(f), ext: (f.name.match(/\.(\w+)$/)?.[1] || f.type.split('/')[1] || 'jpg').toLowerCase().replace('jpeg', 'jpg') });
    e.target.value = ''; draw();
  } });
  const draw = () => {
    body.replaceChildren(...[
      // a heading not in the usual form is edited as one line, so nothing in it is lost
      a.raw != null ? input('Heading', 'raw', 'big') : [
        input('Title', 'title', 'big'),
        h('div', { class: 'log-row' }, input('Year', 'year'), input('Artist', 'artist')),
        input('Series (optional)', 'series'),
        input('Detail (optional, e.g. no. 2 in the series)', 'detail'),
        a.extra && input('Note', 'extra')],
      h('div', { class: 'art-pics' },
        a.files.map((f, i) => h('div', { class: 'art-pic' }, f.blob ? h('img', { src: f.url, alt: '' }) : h('span', { html: renderInline(vault, `![[${f.name}]]`) }),
          h('button', { type: 'button', class: 'art-pic-x', 'aria-label': 'Remove this picture', onclick: () => { if (f.blob) URL.revokeObjectURL(f.url); a.files.splice(i, 1); draw(); } }, '×'))),
        h('button', { type: 'button', class: 'art-pic-add', onclick: () => picker.click() }, a.files.length ? '+ Another picture' : '+ Add a picture')),
      picker].flat().filter(Boolean));
    hydrateImages(vault, body);
  };
  const save = saveOnce(() => back, async () => {
    document.activeElement?.blur?.();
    if (a.raw != null ? !a.raw.trim() : !a.title.trim()) { keep(); return; }
    const head = (a.raw != null ? a.raw.trim() : artHead(a)).replace(/\[/g, '(').replace(/\]/g, ')');
    const names = new Map();
    try {
      for (const f of fresh()) {
        const name = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, '0')).join('') + '.' + f.ext;
        await vault.write(`attachments/${name}`, f.blob);
        names.set(f, name);
      }
    } catch (e) { toast('The picture could not be saved. Nothing was changed.'); return; }
    const pics = a.files.map((f) => names.get(f) || f.name);
    if (num == null) {
      update(path, (text) => {
        const n = Math.max(0, ...[...text.matchAll(/^### (\d+)\. /gm)].map((m) => +m[1])) + 1;
        let t = text.replace(/\s*$/, '') + `\n\n### ${n}. ${head}\n` + pics.map((x) => `\n![[${x}]]\n`).join('');
        const idx = [...t.matchAll(/^\d+\. \[\[#[^\n]*$/gm)].at(-1);
        if (idx) { const at = idx.index + idx[0].length; t = t.slice(0, at) + `\n${artIndexLine(n, head)}` + t.slice(at); }
        return t;
      });
    } else {
      let gone = false;
      update(path, (text) => {
        const b = artBlock(text, num);
        if (!b) { gone = true; return text; }
        // the lines under the heading stay as they are; removed pictures go, new ones follow the last picture
        const isPic = (l) => /^!\[\[[^\]]+\]\]$/.test(l.trim());
        const kept = new Set(pics);
        let under = b.lines.slice(b.start + 1, b.end).filter((l) => !isPic(l) || kept.has(l.trim().slice(3, -2)));
        const added = pics.filter((x) => !b.pics.includes(x));
        if (added.length) {
          let last = under.length - 1; while (last >= 0 && !under[last].trim()) last--;
          under = [...under.slice(0, last + 1), ...added.flatMap((x) => ['', `![[${x}]]`]), ''];
        }
        // one blank line after the heading and before the next entry, as the entries already read
        under = under.join('\n').replace(/\n{3,}/g, '\n\n').trim();
        under = under ? ['', ...under.split('\n'), ''] : [''];
        const lines = [...b.lines.slice(0, b.start), `### ${num}. ${head}`, ...under, ...b.lines.slice(b.end)];
        // its line in the Index follows the new heading
        return lines.map((l) => (l.startsWith(`${num}. [[#${num}. `) ? artIndexLine(num, head) : l)).join('\n');
      });
      if (gone) { toast('That entry changed meanwhile. Nothing was saved.'); return; }
    }
    if (num == null) { pendingFind = head.replace(/^“|”.*$/g, '').split(/\s+/).slice(0, 3).join(' ').toLowerCase(); setTimeout(jumpToFound, 150); }
    close();
  });
  const back = h('div', { class: 'sheet-back', onclick: (e) => { if (e.target === back) save(); } },
    h('div', { class: 'sheet log-sheet', role: 'dialog', 'aria-label': num != null ? 'Artwork' : 'New artwork' },
      h('div', { class: 'log-head' }, num != null ? `No. ${num}` : 'New artwork'),
      body,
      h('div', { class: 'ts-bar' },
        h('button', { type: 'button', class: 'send', 'aria-label': 'Save and go back', title: 'Save and go back', onclick: save }, h('span', { class: 'pg-icon', 'aria-hidden': 'true', html: pix(ICONS.enter) })))));
  draw();
  document.body.append(back);
  requestAnimationFrame(() => { const sh = $('.log-sheet', back); if (sh && isMobile()) sh.style.height = sh.getBoundingClientRect().height + 'px'; if (num == null) $('.log-field.big', back)?.focus(); });
}
// ── Collections edited by entries (Levin, 16 Nov 2026: "Just like Event log, polaroid log can properly be edited with a
// 'new entry' field, i need to be able to move things around in the above lists and add to them"). Mother Flame is where
// these are kept now, not Apple Notes. A tap on an entry opens its sheet: its text and the lines under it (or a heading,
// its text and pictures), ↑ ↓ to move it, the group it belongs to, ⌫ to delete. The numbers, the 3a/3b lines and the
// note's own index follow by themselves (app/js/coll.js); the rest of the file stays exactly as it was.
const COLL = {
  'Notes/Novelty lists.md': { kind: 'items' },
  'Notes/Set of beliefs.md': { kind: 'items', numbered: true, hardBreaks: true },
  'Notes/Data Storage.md': { kind: 'items' },
  'Notes/Object-Item Names.md': { kind: 'items', numbered: true },
  'Notes/Vegan Recipes.md': { kind: 'sections', level: 2, pics: true },
  'Notes/Poems.md': { kind: 'sections', level: 2 },
  'Notes/Longer Quotes.md': { kind: 'sections', level: 3, numbered: true },
  'Notes/Tattoo Ideas.md': { kind: 'sections', level: 3, numbered: true, pics: true },
  'Notes/Stand Databook.md': { kind: 'sections', level: 3, numbered: true, pics: true, alpha: true, wiki: true },
  // (Levin, 16 Nov 2026: "apply these changes (making editable) to Kontokorrent Dokument, Kontokorrent, and Bucket List")
  'Notes/🏛️ Das Kontokorrent Dokument 🏛️.md': { kind: 'labels' },
  'Notes/💎KONTOKORRENT💎.md': { kind: 'items', headStart: /^\*\*[^*\n]+:\*\*/, headRe: /^(\*\*[^*\n]+:\*\* ?)(.*?)((?: {2,})?)$/, who: true, noGroups: true },
  'Notes/Bucket List.md': { kind: 'items', bucket: true, top: true },
};
const collDoc = (path, t = vault.read(path) || '') => coll.load(t, COLL[path], md.splitFrontmatter(t).bodyStart);
// one change to the file as it is now; null (and a word) if the entry changed meanwhile
function collRun(path, op) {
  let res = null;
  update(path, (t) => { const r = coll.apply(t, COLL[path], md.splitFrontmatter(t).bodyStart, op); if (!r) return t; res = r; return r.text; });
  if (!res) toast('This entry changed meanwhile. Nothing was saved.');
  return res;
}
// (a note's own index, its "Index" heading, the divider under it, a row of [[#Place]] links: in the file, not on the page)
const collHidden = (c) => c.kind === 'other' && c.raw.split('\n').every((l) => !l.trim() || /^#+ .*index\s*$/i.test(l)
  || /^\d+\. \[\[[^\n]*\]\]\s*$/.test(l) || /^[\s–—-]{3,}$/.test(l) || /^\s*\[\[#/.test(l) && !l.replace(/\[\[#[^\]]+\]\]/g, '').replace(/[\s·]/g, ''));
function collView(path, text) {
  const cfg = COLL[path], doc = collDoc(path, text), body = text.slice(md.splitFrontmatter(text).bodyStart);
  const all = coll.entries(doc);
  const marks = [];
  const els = doc.chunks.map((c, i) => {
    if (collHidden(c)) return null;
    const el = h('div', { class: 'blk' + (c.kind === 'entry' ? ' coll-entry' : ' coll-other'), html: renderMarkdown(vault, c.raw, body) });
    if (c.kind === 'entry') {
      el.id = `ce-${i}`;
      marks.push({ id: el.id, text: coll.titleOf(c.raw, cfg).slice(0, 80) });
      el.addEventListener('click', (ev) => { if (!ev.target.closest('a, button, input, audio')) openCollEntry(path, c.raw); });
    } else if (coll.isGroup(c)) { el.id = `cg-${i}`; marks.push({ id: el.id, text: coll.groupLabel(c), head: true }); }
    return el;
  }).filter(Boolean);
  // a note of headings keeps its Index from three up, as before it took entries (Levin, 17 Nov 2026: Poems lost it)
  const index = (all.length >= 8 || (cfg.kind === 'sections' && all.length >= 3) || marks.filter((m) => m.head).length >= 3 || doc.chunks.some((c) => collHidden(c) && /\[\[/.test(c.raw))) && h('button', { class: 'note-index', 'aria-label': 'Index', title: 'Index', onclick: () => openIndex(marks) }, h('span', { class: 'menu-lines', 'aria-hidden': 'true' }), 'Index');
  return h('div', {},
    index && h('div', { class: 'coll-top' }, index),
    h('article', { class: `prose coll coll-${cfg.kind}` }, els));
}
// the sheet for one entry (raw: its text in the file) or a new one
// a line was added in a sheet: the list goes to its end and the new line takes the typing, inside the tap itself, so
// the iPhone brings up its keyboard (Levin, 18 Dec 2026: "Im unable to scroll down and add to this list")
function toNewLine(body) {
  const f = [...body.querySelectorAll('.log-line .log-field')].at(-1); if (!f) return;
  body.scrollTop = body.scrollHeight; f.focus({ preventScroll: true });
  requestAnimationFrame(() => { body.scrollTop = body.scrollHeight; });
}
function openCollEntry(path, raw = null) {
  $('.sheet-back')?.remove();
  const cfg = COLL[path], items = cfg.kind === 'items';
  let doc = collDoc(path);
  const groups = () => cfg.noGroups ? [] : doc.chunks.map((c, i) => ({ c, i })).filter(({ c }) => coll.isGroup(c) && coll.entries(doc).some((x) => coll.groupOf(doc, x) === c));
  // how a new entry and a new line under one begin, as the note already writes them
  const ents = coll.entries(doc);
  // (the lead most entries have: "- [ ] " in Novelty lists, "- " in Data Storage)
  const leadOf = () => { if (cfg.numbered) return '1. '; const n = {}; ents.forEach((c) => { const l = coll.fields(c.raw, cfg).lead; n[l] = (n[l] || 0) + 1; }); return Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0] || '- '; };
  const childLead = (e) => e.lines?.find(Boolean)?.lead.replace(/\d+[a-z]\. $/, '1a. ')
    || ents.map((c) => coll.fields(c.raw, cfg).lines?.find((x) => x && /^\s+\S/.test(x.lead) && x.lead.match(/^\s*/)[0].length <= 4))?.find(Boolean)?.lead
    || '\t- ';
  let e = raw ? coll.fields(raw, cfg) : items ? { lead: leadOf(), text: '', hb: '', lines: [], ok: true, who: '' } : { num: cfg.numbered ? 1 : null, title: '', gap: true, text: '', pics: [], ok: true };
  if (raw && items) e.lines = e.lines.map((x) => ({ ...x }));
  if (raw && !items) e.pics = [...e.pics];
  // the Bucket List's numbers ("22\. ", "22\*\. ") and a Kontokorrent name ("**Alp:** ") are shown as plain fields
  const plain = () => {
    if (!items || !e.ok) return;
    if (cfg.bucket) { e.text = e.text.replace(/^\d+\\\. /, ''); e.lines.forEach((l) => { const m = l.text.match(/^\d+((?:\\\*)+)\\\. (.*)$/); if (m) l.text = '*'.repeat(m[1].length / 2) + ' ' + m[2]; }); }
    if (cfg.who) e.who = (e.lead || '').replace(/^\*\*|:\*\*\s*$/g, '').trim();
  };
  plain();
  const pay = { sign: '+', amount: '', what: '' };  // Kontokorrent: an amount to add to the line
  // (a stand's name is a [[link]] in its heading and the index: typed plain, written with its brackets)
  const unwiki = () => { if (cfg.wiki && e.ok && !items) e.title = e.title.replace(/^\[\[([^\]]*)\]\]$/, '$1'); };
  unwiki();
  let rawNew = null, dirty = false, group = raw ? null : groups().at(-1)?.i ?? null;
  const files = [];  // pictures added in this sheet, written when it is saved
  const close = () => { files.forEach((f) => URL.revokeObjectURL(f.url)); back.remove(); };
  const field = (label, value, set, opts = {}) => {
    const el = h(opts.area ? 'textarea' : 'input', { class: 'log-field' + (opts.big ? ' big' : ''), rows: opts.area ? 1 : undefined, placeholder: label, 'aria-label': label,
      oninput: (ev) => { set(ev.target.value); dirty = true; if (opts.area) grow(ev.target); } });
    el.value = value;
    return el;
  };
  const picker = h('input', { type: 'file', accept: 'image/*', multiple: true, style: 'display:none', onchange: (ev) => {
    for (const f of ev.target.files) files.push({ blob: f, url: URL.createObjectURL(f), ext: (f.name.match(/\.(\w+)$/)?.[1] || f.type.split('/')[1] || 'jpg').toLowerCase().replace('jpeg', 'jpg') });
    ev.target.value = ''; dirty = true; draw();
  } });
  const head = h('div', { class: 'log-head' });
  const body = h('div', { class: 'log-body' });
  const where = () => { const list = coll.entries(doc), k = list.findIndex((c) => c.raw === raw); return k < 0 ? '' : `${k + 1} of ${list.length}`; };
  const draw = () => {
    head.replaceChildren(...[raw ? (coll.titleOf(raw, cfg).slice(0, 40) || 'Entry') : 'New entry', raw && h('span', { class: 'coll-where' }, where())].filter(Boolean));
    const kids = [];
    const gs = groups();
    if (gs.length) {
      const mine = raw ? coll.groupOf(doc, coll.entries(doc).find((c) => c.raw === raw)) : doc.chunks[group];
      kids.push(h('div', { class: 'quick-chips' }, gs.map(({ c, i }) => h('button', { type: 'button', class: 'chip' + (c === mine ? ' on' : ''), onclick: () => {
        if (!raw) { group = i; draw(); return; }
        if (c !== mine) move('group', i);
      } }, coll.groupLabel(c)))));
    }
    if (!e.ok) {
      kids.push(h('p', { class: 'log-note' }, 'This entry has a form the fields cannot show. Edit its text here.'),
        field('Entry', raw, (v) => { rawNew = v; }, { area: true }));
    } else if (items && cfg.who) {
      // a new entry: tap the person (or type a new name); it is added to their line (Levin, 16 Nov 2026)
      const people = raw ? [] : coll.entries(doc).map((c) => coll.titleOf(c.raw, cfg));
      kids.push(people.length > 0 && h('div', { class: 'quick-chips' }, people.map((n) => h('button', { type: 'button', class: 'chip' + ((e.who || '').trim().toLowerCase() === n.toLowerCase() ? ' on' : ''), onclick: () => { e.who = n; dirty = true; draw(); } }, n))),
        field('Who', e.who || '', (v) => { e.who = v; }, { big: true }),
        raw && field('Account', e.text, (v) => { e.text = v; }, { area: true }),
        h('div', { class: 'log-row kk-add' },
          h('button', { type: 'button', class: 'chip' + (pay.sign === '+' ? ' on' : ''), title: 'They owe me', onclick: () => { pay.sign = '+'; draw(); } }, '+ they owe'),
          h('button', { type: 'button', class: 'chip' + (pay.sign === '-' ? ' on' : ''), title: 'I owe them', onclick: () => { pay.sign = '-'; draw(); } }, '– I owe')),
        h('div', { class: 'log-row' }, field('CHF', pay.amount, (v) => { pay.amount = v; }), field('What for (optional)', pay.what, (v) => { pay.what = v; })));
      for (let i = kids.length - 1; i >= 0; i--) if (!kids[i]) kids.splice(i, 1);
    } else if (items) {
      kids.push(field('Text', e.text, (v) => { e.text = v; }, { area: true, big: true }));
      kids.push(h('div', { class: 'log-lines' },
        e.lines.map((l, i) => h('div', { class: 'log-line coll-line', style: `padding-left:${Math.max(0, (l.lead.match(/^\s*/)[0].replace(/ {4}/g, '\t').length - 1)) * 16}px` },
          field('Line', l.text, (v) => { l.text = v; }, { area: true }),
          i > 0 && h('button', { type: 'button', class: 'coll-mini', 'aria-label': 'Move this line up', title: 'Move up', onclick: () => { [e.lines[i - 1], e.lines[i]] = [e.lines[i], e.lines[i - 1]]; dirty = true; draw(); } }, '↑'),
          h('button', { type: 'button', class: 'coll-mini', 'aria-label': 'Remove this line', title: 'Remove', onclick: () => { e.lines.splice(i, 1); dirty = true; draw(); } }, '×'))),
        h('button', { type: 'button', class: 'link log-add', onclick: () => { e.lines.push({ lead: childLead(e), text: '', hb: '' }); dirty = true; draw(); toNewLine(body); } }, '+ Add a line under it')));
    } else {
      kids.push(field('Title', e.title, (v) => { e.title = v; }, { big: true }), field('Text', e.text, (v) => { e.text = v; }, { area: true }));
      if (cfg.pics || e.pics.length) {
        const old = e.pics.map((p, i) => {
          const img = h('img', { alt: '' });
          vault.assetURL(resolveLink(vault, p, []) || p).then((u) => { if (u) img.src = u; });
          return h('div', { class: 'art-pic' }, img, h('button', { type: 'button', class: 'art-pic-x', 'aria-label': 'Remove this picture', onclick: () => { e.pics.splice(i, 1); dirty = true; draw(); } }, '×'));
        });
        kids.push(h('div', { class: 'art-pics' }, old,
          files.map((f, i) => h('div', { class: 'art-pic' }, h('img', { src: f.url, alt: '' }),
            h('button', { type: 'button', class: 'art-pic-x', 'aria-label': 'Remove this picture', onclick: () => { URL.revokeObjectURL(f.url); files.splice(i, 1); draw(); } }, '×'))),
          h('button', { type: 'button', class: 'art-pic-add', onclick: () => picker.click() }, e.pics.length + files.length ? '+ Another picture' : '+ Add a picture')), picker);
      }
    }
    // (redrawn while open, after a line is moved, removed or added: the fields get their height at once and the list
    // stays where it was scrolled to, 18 Dec 2026; before, each redraw jumped back to the top)
    const top = body.scrollTop;
    body.replaceChildren(...kids);
    if (body.isConnected) { body.querySelectorAll('textarea').forEach(grow); body.scrollTop = top; }
    requestAnimationFrame(() => body.querySelectorAll('textarea').forEach(grow));
  };
  // the entry as the fields now have it (null: nothing in it)
  const build = (names = []) => {
    if (!e.ok) return rawNew != null ? rawNew.replace(/\s*$/, '') : raw;
    if (items) {
      const one = (x) => x.replace(/\s*\n\s*/g, ' ').trim();
      const lines = e.lines.map((l) => ({ ...l, text: one(l.text) })).filter((l) => l.text);
      let text = one(e.text), lead = e.lead;
      if (cfg.who) {
        const who = one(e.who || ''); if (!who) return null;
        lead = `**${who}:** `;
        const amt = pay.amount.trim().replace(/^chf\s*/i, '');
        if (amt) text = `${text}${text ? ' ' : ''}${pay.sign === '-' ? '-' : '+'} CHF ${amt}${pay.what.trim() ? ` (${one(pay.what)})` : ''}`;
      } else if (!text) return null;
      if (cfg.bucket) {
        text = `0\\. ${text}`;
        lines.forEach((l) => { const m = l.text.match(/^(\*+) (.*)$/); if (m && /^\s+- $/.test(l.lead)) l.text = `0${'\\*'.repeat(m[1].length)}\\. ${m[2]}`; });
      }
      const out = { ...e, lead, text, lines };
      if (cfg.hardBreaks) [out, ...lines].forEach((x, i, a) => { x.hb = i < a.length - 1 ? '  ' : ''; });
      return coll.write(out, cfg);
    }
    let title = e.title.replace(/\s*\n\s*/g, ' ').trim();
    if (!title) return null;
    if (cfg.wiki && !/^\[\[.*\]\]$/.test(title)) title = `[[${title.replace(/^\[\[|\]\]$/g, '')}]]`;
    return coll.write({ ...e, title, text: e.text.replace(/\s+$/, '').replace(/^\n+/, ''), pics: [...e.pics, ...names] }, cfg);
  };
  // pending typing goes in with a move; the sheet stays open on the entry where it now is
  const commit = () => {
    if (!raw || !dirty) return true;
    const next = build(); if (!next || next === raw) return true;
    const r = collRun(path, { type: 'edit', raw, next }); if (!r) return false;
    raw = r.raw; e = coll.fields(raw, cfg); if (items) e.lines = e.lines.map((x) => ({ ...x })); else e.pics = [...e.pics]; unwiki(); plain(); pay.amount = ''; pay.what = ''; dirty = false; rawNew = null;
    return true;
  };
  const move = (to, g) => {
    if (!commit()) return;
    const r = collRun(path, { type: 'move', raw, to, group: g }); if (!r) return;
    raw = r.raw; doc = collDoc(path); e = coll.fields(raw, cfg); if (items) e.lines = e.lines.map((x) => ({ ...x })); else e.pics = [...e.pics]; unwiki(); plain();
    draw();
  };
  const save = saveOnce(() => back, async () => {
    document.activeElement?.blur?.();
    const names = [];
    if (files.length) {
      try {
        for (const f of files) {
          const name = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, '0')).join('') + '.' + f.ext;
          await vault.write(`attachments/${name}`, f.blob);
          names.push(name);
        }
      } catch (err) { toast('The picture could not be saved. Nothing was changed.'); return; }
    }
    // Kontokorrent: a new entry for someone who has a line goes onto that line
    if (!raw && cfg.who) {
      const who = (e.who || '').trim().toLowerCase();
      const same = who && coll.entries(collDoc(path)).find((c) => coll.titleOf(c.raw, cfg).toLowerCase() === who);
      if (same) {
        const f = coll.fields(same.raw, cfg);
        e.text = f.text; e.lead = f.lead; e.who = coll.titleOf(same.raw, cfg);
        const n2 = build();
        if (n2 && n2 !== same.raw && collRun(path, { type: 'edit', raw: same.raw, next: n2 })) toast(`Added to ${e.who}`);
        close(); return;
      }
    }
    const next = build(names);
    if (!next) { close(); return; }
    if (!raw) {
      const r = collRun(path, { type: 'add', next, group });
      if (r) { pendingFind = coll.titleOf(r.raw, cfg).split(/\s+/).slice(0, 4).join(' ').toLowerCase(); setTimeout(jumpToFound, 150); }
    } else if ((dirty || names.length) && next !== raw) collRun(path, { type: 'edit', raw, next });
    close();
  });
  const btn = (label, title, fn, cls = 'ts-btn') => h('button', { type: 'button', class: cls, 'aria-label': title, title, onclick: fn }, label);
  const back = h('div', { class: 'sheet-back', onclick: (ev) => { if (ev.target === back) save(); } },
    h('div', { class: 'sheet log-sheet coll-sheet', role: 'dialog', 'aria-label': raw ? 'Entry' : 'New entry' },
      head, body,
      h('div', { class: 'ts-bar' },
        // one order in every sheet (Levin, 17 Nov 2026: "Unify everywhere"): File into, then Delete, then save; no move
        // arrows (Levin, 8 Dec 2026: "We dont need the five leftmost arrows ... Adjust this everywhere")
        raw && btn('⌫', 'Delete', () => { close(); withUndo('Deleted', [path], () => collRun(path, { type: 'delete', raw })); }, 'ts-btn danger'),
        h('button', { type: 'button', class: 'send', 'aria-label': 'Save and go back', title: 'Save and go back', onclick: save }, h('span', { class: 'pg-icon', 'aria-hidden': 'true', html: pix(ICONS.enter) })))));
  draw();
  document.body.append(back);
  requestAnimationFrame(() => { const sh = $('.log-sheet', back); if (sh && isMobile()) sh.style.height = sh.getBoundingClientRect().height + 'px'; if (!raw) $('.log-field.big', back)?.focus(); });
}

// standing payments (Dauerzahlungen; Levin, 16 Nov 2026): what it costs a month and a year in one small line, the
// payments as rows to tap; a row's sheet has a field per column and ⌫ to delete (the ↑ ↓ went on 8 Dec 2026)
const PAYMENTS = 'Notes/Dauerzahlungen.md';
const rowLines = (t, ti) => { const tb = md.parseTables(t)[ti]; return tb ? tb.rows.map((r) => t.split('\n')[r.line]) : []; };
function openPayment(path, ti = 0, line = null) {
  $('.sheet-back')?.remove();
  const tb = md.parseTables(vault.read(path) || '')[ti]; if (!tb) return;
  const row = line != null ? tb.rows.find((r) => (vault.read(path) || '').split('\n')[r.line] === line) : null;
  const cells = tb.header.map((_, i) => (row?.cells[i] ?? '').trim());
  let cur = line, dirty = false;
  const close = () => back.remove();
  // the row as it is in the file now, found by its exact text
  const find = (t) => { const tt = md.parseTables(t)[ti]; return tt?.rows.find((r) => t.split('\n')[r.line] === cur) || null; };
  const body = h('div', { class: 'log-body' },
    tb.header.map((c, i) => { const el = h('input', { class: 'log-field' + (i === 0 ? ' big' : ''), placeholder: c.trim(), 'aria-label': c.trim(), oninput: (ev) => { cells[i] = ev.target.value; dirty = true; } }); el.value = cells[i]; return el; }));
  const commit = () => {
    if (!cur || !dirty) return;
    update(path, (t) => { const r = find(t); if (!r) return t; const n = md.setRow(t, r, cells.map((x) => x.trim())); cur = n.split('\n')[r.line]; return n; });
    dirty = false;
  };
  const save = () => {
    document.activeElement?.blur?.();
    if (!cells.some((x) => x.trim())) { close(); return; }
    if (cur) commit();
    else update(path, (t) => { const tt = md.parseTables(t)[ti]; return tt ? md.addRow(t, tt, cells.map((x) => x.trim())) : t; });
    close();
  };
  const btn = (label, title, fn, cls = 'ts-btn') => h('button', { type: 'button', class: cls, 'aria-label': title, title, onclick: fn }, label);
  const back = h('div', { class: 'sheet-back', onclick: (ev) => { if (ev.target === back) save(); } },
    h('div', { class: 'sheet log-sheet', role: 'dialog', 'aria-label': row ? 'Payment' : 'New payment' },
      h('div', { class: 'log-head' }, row ? cells[0] || 'Payment' : 'New payment'),
      body,
      h('div', { class: 'ts-bar' },
        row && btn('⌫', 'Delete', () => { close(); withUndo('Deleted', [path], () => update(path, (t) => { const r = find(t); return r ? md.deleteRow(t, r) : t; })); }, 'ts-btn danger'),
        h('button', { type: 'button', class: 'send', 'aria-label': 'Save and go back', title: 'Save and go back', onclick: save }, h('span', { class: 'pg-icon', 'aria-hidden': 'true', html: pix(ICONS.enter) })))));
  document.body.append(back);
  requestAnimationFrame(() => { if (!row) $('.log-field.big', back)?.focus(); });
}
function paymentsTable(path, tb, ti, costs) {
  const t = vault.read(path) || '';
  const col = (re) => tb.header.findIndex((c) => re.test(c.trim()));
  const amt = col(/^(amount|betrag|price|preis|cost|kosten)$/i), cyc = col(/^(cycle|interval|rhythmus|turnus)$/i);
  const rest = tb.header.map((_, i) => i).filter((i) => i > 0 && i !== amt && i !== cyc);
  return h('section', { class: 'payments' },
    h('div', { class: 'pay-sum' }, costs.map(([k, v]) => h('span', {}, h('b', {}, v), ' ', k.toLowerCase()))),
    h('div', { class: 'pay-list wk-box' }, tb.rows.map((r) => {
      const c = (i) => (i >= 0 ? (r.cells[i] || '').trim() : ''), line = t.split('\n')[r.line];
      const more = rest.map((i) => c(i) && (/^\d{4}-\d{2}-\d{2}$/.test(c(i)) ? `since ${c(i)}` : c(i))).filter(Boolean).join(' · ');
      return h('button', { type: 'button', class: 'pay-row', onclick: () => openPayment(path, ti, line) },
        h('span', { class: 'pay-name', html: renderInline(vault, c(0)) }),
        h('span', { class: 'pay-amt' }, [c(amt), c(cyc)].filter(Boolean).join(' · ')),
        more && h('span', { class: 'pay-more', html: renderInline(vault, more) }));
    })));
}

function noteView(path, text) {
  const start = md.splitFrontmatter(text).bodyStart, body = text.slice(start);
  const blocks = noteBlocks(body);
  if (!blocks) return h('article', { class: 'prose', html: renderMarkdown(vault, body) });  // (never seen: a note the splitter can't take apart)
  // save one block: its new Markdown replaces its old Markdown in the file as it is now
  // (the page is not drawn again while the cursor stands in it, so one block may be saved several times: each keeps what it said last, `was` is the
  // whole note as this page knows it, `added` what the last, empty line has added. Before, a list saved a second time stood in the note twice)
  let was = text, added = ''; const tails = blocks.map((b) => b.raw.match(/\s*$/)[0]), place = (i) => blocks.slice(0, i).reduce((n, b) => n + b.raw.length, start);
  const save = (i, md2) => {
    const old = blocks[i].raw, next = md2.trim() ? md2.trim() + tails[i] : '';
    if (next === old) return;
    const at = place(i), before = was, mine = was.slice(0, at) + next + was.slice(at + old.length);
    was = mine; blocks[i].raw = next;
    update(path, (t) => t === before ? mine : old && t.slice(at, at + old.length) === old ? t.slice(0, at) + next + t.slice(at + old.length)
      : old && t.includes(old) ? t.replace(old, () => next) : merge3(before, mine, t));
  };
  const own = new Map();  // (a block's element: its number)
  // (a note's own index: lines of [[#Heading]] links, or of [[Name]] links that its headings carry, as in Stand Databook)
  const headed = new Set([...body.matchAll(/^#{1,6}\s.*$/gm)].flatMap((m) => [...m[0].matchAll(/\[\[([^\]|#]+)/g)].map((x) => x[1].trim().toLowerCase())));
  // (line by line: the one pattern over the whole list took exponentially long once a line did not fit, and the page froze;
  // Levin, 24 Nov 2026, the Art Log, after a heading with [square brackets] went into its index line)
  const isIndexList = (b) => b?.type === 'list' && b.raw.trim().split('\n').every((l) => /^\s*(\d+\.|[-*])\s+\[\[.+\]\]\s*$/.test(l))
    && [...b.raw.matchAll(/\[\[([^\]|]+)/g)].every((x) => x[1].startsWith('#') || headed.has(x[1].trim().toLowerCase()));
  const next = (i, d) => { let j = i + d; while (blocks[j]?.type === 'space') j += d; return blocks[j]; };
  const hadIndex = blocks.some(isIndexList);
  const blockEl = (b, i) => {
    if (b.type === 'space') return null;
    // the note's own index stays in the file but not on the page: the Index button shows it (with its heading and the divider after it)
    if (isIndexList(b) || (b.type === 'heading' && /^#+\s*([^\n]*:\s*)?index\s*$/i.test(b.raw.trim()) && isIndexList(next(i, 1)))
      || (b.type === 'paragraph' && /^[\s–—-]{3,}$/.test(b.raw.trim()) && isIndexList(next(i, -1)))) return null;
    const el = h('div', { class: 'blk', html: renderMarkdown(vault, b.raw, body) });
    if (!EDITABLE.has(b.type)) return el;
    own.set(el, i); el.dataset.n = i;
    return editableBlock(el, (v) => save(i, v));
  };
  const els = blocks.map(blockEl).filter(Boolean);
  // a last, empty line to write on (and the whole note, when it is empty)
  els.push(editableBlock(h('div', { class: 'blk blk-new', 'data-placeholder': body.trim() ? '' : 'Write…' }), (v) => {
    const now = v.trim(), had = added; if (now === had) return;
    added = now;
    update(path, (t) => {  // (written on a second time: it takes its own place, also when the other device has added something after it)
      const rest = t.replace(/\s*$/, ''), k = had ? ('\n\n' + rest + '\n\n').lastIndexOf('\n\n' + had + '\n\n') : -1;
      const head = (k < 0 ? rest : rest.slice(0, k)).replace(/\s*$/, ''), after = k < 0 ? '' : rest.slice(k + had.length).trim();
      return [head.trim() ? head : '', now, after].filter(Boolean).join('\n\n') + '\n';
    });
  }));
  // a log by days (a "## 13 Nov 2026 …" heading per day, as Stella's digest): each day in a white box of its own, so a
  // scroll down shows at once where one day ends (Levin, 13 Nov 2026)
  const DAYHEAD = path === JOURNAL ? /^(?:(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,? )?\d{1,2} [A-Za-z]{3,} \d{4}\b/ : /^(\d{1,2}\.? [A-Za-zä]{3,}\.? \d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}\.\d{1,2}\.\d{4})\b/;
  const isDay = (x) => x.firstElementChild?.tagName === 'H2' && DAYHEAD.test(x.textContent.trim());
  let kids = els;
  if (els.filter(isDay).length >= (path === JOURNAL ? 1 : 2)) {
    kids = []; let box = null;
    for (const x of els) {
      if (isDay(x)) { box = h('div', { class: 'day-box' }, x); kids.push(box); }
      else if (box && !x.classList.contains('blk-new') && x.firstElementChild?.tagName !== 'H2' && x.firstElementChild?.tagName !== 'H1') box.append(x);
      else { box = x.firstElementChild?.tagName === 'H2' ? null : box; kids.push(x); }
    }
  }
  const el = h('article', { class: 'prose note-edit' + (kids !== els ? ' by-day' : '') }, kids);
  // a long collection gets an index: its headings and top-level items, tap one to jump there; a note with headings lists
  // only those (Levin, 13 Nov 2026: its lines made no sense as headers there)
  const B = ':scope > .blk, :scope > .day-box > .blk';
  const heads = [...el.querySelectorAll(B.split(', ').map((x) => `${x} > :is(h2, h3)`).join(', '))].filter((x) => x.textContent.replace(/[\s#*_]/g, ''));  // (an empty heading is left out)
  // (one level: plain rows; two: the main headings bold, the ones under them plain)
  if (heads.length >= 2) heads.forEach((x) => { if (x.tagName === 'H3' || !heads.some((y) => y.tagName === 'H3')) x.dataset.plain = '1'; });
  const marks = heads.length >= 2 ? heads : [...el.querySelectorAll(B.split(', ').flatMap((x) => [`${x} > :is(h1, h2, h3)`, `${x} > ul > li`, `${x} > ol > li`]).join(', '))];
  marks.forEach((m, i) => { m.id ||= `ix-${i}`; });
  // (a heading's words in brackets at its end stay out of the Index: "13 Nov 2026 (nightly run …)" is "13 Nov 2026")
  // (a heading's own marks stay out: [[ ]] brackets, stray # and * at its end; a day's "(nightly run …)" too)
  const label = (m) => (m.matches('li') ? [...m.childNodes].filter((c) => !(c.nodeType === 1 && /^(UL|OL)$/.test(c.tagName))).map((c) => c.textContent).join('')
    : m.textContent.replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2').replace(/[\s#*_]+$/, '').replace(DAYHEAD.test(m.textContent.trim()) ? /\s*\([^)]*\)\s*$/ : /(?!)/, '')).replace(/\s+/g, ' ').trim().slice(0, 80);
  // the Art Log's Index shows its entries as the file's own index does: title, year and artist, without the note
  const artShown = path === ART && new Map([...text.matchAll(/^(\d+)\. \[\[#[^|\n]*\|(.*)\]\]\s*$/gm)].map((x) => [x[1], x[2]]));
  const labelOf = (m) => { const l = label(m), n = artShown && !m.matches('li') && l.match(/^(\d+)\. /)?.[1]; return n && artShown.get(n) ? `${n}. ${artShown.get(n).replace(/\*/g, '')}` : l; };
  // the small Index up top: for a long note, one with three or more headings, or one that had its own index
  const index = (marks.length >= 8 || hadIndex || heads.length >= 3 || (heads.length >= 2 && el.querySelectorAll('li').length >= 8)) && h('button', { class: 'note-index', 'aria-label': 'Index', title: 'Index', onclick: () => openIndex(indexEntries(marks, labelOf)) }, h('span', { class: 'menu-lines', 'aria-hidden': 'true' }), 'Index');
  const lines = md.taskLines(text), boxesIn = (x) => [...x.querySelectorAll('input[type=checkbox]')];
  // the line of a box in its block's Markdown: the one line that reads differently with the box ticked and unticked; else by its number
  const lineOf = (box, blk, i) => {
    const raw = blocks[i].raw, on = blockToMarkdown(blk).trim().split('\n'); box.checked = !box.checked; const off = blockToMarkdown(blk).trim(); box.checked = !box.checked;
    if (off + tails[i] === raw) return off.split('\n').findIndex((l, k) => l !== on[k]);
    const t = md.taskLines(raw), all = boxesIn(blk); return t.length === all.length ? t[all.indexOf(box)] : -1;
  };
  // the note drawn again while he writes in it: the cursor goes back into the same words, so that what he types next is not lost
  const drawAgain = (blk) => {
    // (the cursor's own block: in Safari a click on a box gives its list the focus, while the cursor stays in the paragraph)
    const s = getSelection(), at = s.rangeCount ? s.getRangeAt(0) : null, c = at?.endContainer, a = (c?.nodeType === 1 ? c : c?.parentElement)?.closest('.blk'), i = own.get(a);
    if (i === undefined) { document.activeElement?.blur?.(); return renderMain(); }
    const lisOf = (x) => [...x.querySelectorAll('li')], words = (x) => [...x.childNodes].filter((c) => !/^[UO]L$/.test(c.nodeName)).map((c) => c.textContent).join('').replace(/[📅✅] \d{4}-\d\d-\d\d/gu, '').replace(/\s+/g, ' ').trim();
    const li = (c.nodeType === 1 ? c : c.parentElement).closest('li'), home = li && a.contains(li) ? li : a, k = lisOf(a).indexOf(home), many = lisOf(a).length, said = words(home);
    const r = document.createRange(); r.selectNodeContents(home); r.setEnd(c, at.endOffset); let left = r.toString().length;
    a.flush(); document.activeElement?.blur?.(); renderMain();
    const b = document.querySelector(`#main .blk[data-n="${i}"]`); if (!b) return;
    const lis = lisOf(b), to = k < 0 ? b : [k + (a === blk ? lis.length - many : 0), k, ...lis.keys()].map((j) => lis[j]).find((x) => x && words(x) === said); if (!to) return;
    b.focus({ preventScroll: true });
    const w = document.createTreeWalker(to, NodeFilter.SHOW_TEXT); let x = null; while (w.nextNode()) { x = w.currentNode; if (left <= x.length) break; left -= x.length; }
    if (x) s.collapse(x, Math.min(left, x.length)); else s.collapse(to, 0);
  };
  const tick = (box, line) => {
    const blk = box.closest('.blk'), i = own.get(blk), inNote = document.activeElement?.closest?.('.blk');
    if (i === undefined || (!inNote && was === text && vault.read(path) === text)) return update(path, (t) => md.toggleItem(t, line));  // (nobody writes in the note: it is drawn again at once)
    box.checked = !box.checked; blk.flush(); box.checked = !box.checked;  // (what he has typed in this very list is saved first, without the tick)
    const k = lineOf(box, blk, i), raw = blocks[i].raw, next = k < 0 ? raw : md.toggleItem(raw, k);
    if (next === raw) { box.checked = !box.checked; return; }
    const at = place(i), before = was, n = was.slice(0, at).split('\n').length - 1 + k, mine = was.slice(0, at) + next + was.slice(at + raw.length);
    was = mine; blocks[i].raw = next;
    update(path, (t) => {
      if (t === before) return mine;
      // the other device has written meanwhile: the same line there, moved on or reworded in its place; ticked there already, it stays ticked
      const to = lineAfter(before, t, n), m = to.line ?? (to.of === to.count ? to.from + n - to.was : -1), there = md.parseItemLine(t.split('\n')[m] ?? '');
      return !there?.checkbox ? merge3(before, mine, t) : there.checked === box.checked ? t : md.toggleItem(t, m);
    });
    // the page keeps its words (the cursor may stand in them): sub-tasks are ticked along, and each box carries the date that belongs to its line
    const L = next.split('\n'), t = md.taskLines(next), all = boxesIn(blk);
    if (t.length !== all.length || L.length !== raw.split('\n').length) return drawAgain(blk);  // (a repeating task has a new line)
    all.forEach((x, j) => { const it = md.parseItemLine(L[t[j]]); if (x !== box && x.checked === it.checked) return; x.checked = it.checked; x.dataset.done = it.done || ''; });
    blk.kept();
  };
  boxesIn(el).forEach((box, i) => {
    box.disabled = false; box.contentEditable = 'false';
    box.addEventListener('change', () => tick(box, lines[i]));
  });
  const out = index ? h('div', {}, index, el) : el;
  if (path === ART) {
    // read as before, not typed into: a tap on an entry (its heading or lines) opens it in the artwork sheet; a tap on a
    // picture shows it full screen, to zoom into (Levin, 8 Dec 2026; before, it opened the sheet too)
    el.querySelectorAll('[contenteditable]').forEach((b) => { b.contentEditable = 'false'; });
    el.querySelectorAll('.blk-new').forEach((b) => b.remove());
    el.classList.add('log-page', 'art-page');
    el.addEventListener('click', (ev) => {
      if (ev.target.closest('a, button, input')) return;
      const im = ev.target.closest('img');
      if (im?.getAttribute('src')) { openZoom(im); return; }
      let blk = ev.target.closest('.blk');
      while (blk && !blk.querySelector(':scope > :is(h1, h2, h3)')) blk = blk.previousElementSibling;
      const n = blk?.querySelector(':scope > h3')?.textContent.match(/^(\d+)\./)?.[1];
      if (n) openArtNew(path, +n);
    });
    return out;
  }
  return LOGS[path] ? logPage(path, el, out) : out;
}
// the Index's entries; dated entries ("136. [30.10.2026, …] …", the Event Log) are listed by their date, under their year
// (Levin, 8 Nov 2026: jump to a date, then read what happened that day)
function indexEntries(marks, label) {
  const plain = [], dated = [], other = [];
  for (const m of marks) {
    const text = label(m), d = m.matches('li') && text.match(/^\d+\**\.\s*\[(\d{1,2})\.(\d{1,2})\.(\d{4})[,\]]?\s*(.*)$/);
    if (!d) { (m.matches('li') && dated.length ? other : plain).push({ id: m.id, text, head: !m.matches('li') && !m.dataset.plain }); continue; }
    // what follows the date: the bracket's place or company, else the first words after it (the label may be cut short)
    const [, dd, mm, yyyy, after] = d, where = after.includes(']') ? after.slice(0, after.indexOf(']')) : after, rest = after.slice(after.indexOf(']') + 1);
    const day = new Date(+yyyy, +mm - 1, +dd);
    dated.push({ id: m.id, year: yyyy, t: day.getTime(), text: `${day.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} · ${(where || rest).trim()}`.slice(0, 80) });
  }
  if (!dated.length) return plain;
  // newest year first, each year's days newest first; entries without a clear date at the end
  const years = [...new Set(dated.map((x) => x.year))].sort((x, y) => y - x);
  return [...plain, ...years.flatMap((y) => { const days = dated.filter((x) => x.year === y).sort((x, z) => z.t - x.t); return [{ id: days[0].id, text: y, head: true }, ...days]; }),
    ...(other.length ? [{ id: other[0].id, text: 'Without a date', head: true }, ...other] : [])];
}
function openIndex(entries) {
  $('.sheet-back')?.remove();
  const close = () => back.remove();
  const back = h('div', { class: 'sheet-back', onclick: (e) => { if (e.target === back) close(); } },
    // as tall as the ≡ sheet (in reach of the thumb); pulled up, it grows (Levin, 8 Nov 2026)
    h('div', { class: 'sheet low', role: 'dialog', 'aria-label': 'Index' },
      h('div', { class: 'sheet-head' }, h('span', { class: 'label' }, 'Index'), h('button', { class: 'quiet', 'aria-label': 'Close', onclick: close }, '×')),
      entries.map((e) => h('button', { class: 'sheet-item' + (e.head ? ' ix-head' : ''), onclick: () => { close(); document.getElementById(e.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, e.text || '—'))));
  document.body.append(back);
}
// one block of a note, editable in place; links open on a tap while it isn't being edited
function editableBlock(el, save) {
  let before = null;
  el.contentEditable = 'true';
  el.spellcheck = true;
  el.addEventListener('mousedown', (e) => {
    const a = e.target.closest('a');
    if (!a || document.activeElement === el) return;
    e.preventDefault();
    const href = a.getAttribute('href') || '';
    // an index entry ([[Name]] or [[#Heading]]) jumps to its place in the note, as a tap outside an editable block does
    // (Levin, 15 Nov 2026: it opened an empty page)
    if (href.startsWith('#~')) document.getElementById(href.slice(2))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    else if (a.target === '_blank' || /^https?:/.test(a.href)) openOut(a.href);
    else location.hash = href;
  });
  el.addEventListener('focus', () => { before = el.innerHTML; });
  el.flush = () => { if (before !== null && el.innerHTML !== before) { before = el.innerHTML; save(blockToMarkdown(el)); } };  // (saved while the cursor stays)
  el.kept = () => { if (before !== null) before = el.innerHTML; };  // (changed by the app, not by him)
  el.addEventListener('blur', () => { el.flush(); before = null; });
  // pasted text comes in plain (formatting from web pages would turn into odd Markdown)
  el.addEventListener('paste', (e) => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); });
  return el;
}
// leaving the app while writing saves what was written
document.addEventListener('visibilitychange', () => { if (document.hidden && document.activeElement?.classList?.contains('blk')) document.activeElement.blur(); });
// a new day redraws everything (the dailies open again, Today moves on), even if the app stayed open overnight
let shownDay = iso(new Date());
// (a folder left open past its 10 minutes closes even when nothing else redraws the sidebar)
setInterval(() => { if (!$('#side .search:focus') && Object.entries(ui.open || {}).some(([k, v]) => v === true && ui.openAt?.[k] && Date.now() - ui.openAt[k] > FOLDER_KEEP)) renderSide(); }, 60000);
setInterval(() => { if (iso(new Date()) !== shownDay && vault.backend) { shownDay = iso(new Date()); renderSide(); renderTabbar(); render(); } }, 60000);
// coming back to the app keeps the page it was on: it is never taken to the Lab by force (Levin, 8 Nov 2026); only a fresh
// start opens on the Lab

// a right click (or Ctrl+click) on a task's words: the app's menu, as beside them. Safari put the cursor into the words, and
// their raw text, before it said 'contextmenu', and its own menu came. So the click is taken first: what was being written
// elsewhere is saved, and these words stay as they are. (Words he is writing in keep Safari's menu: Copy, Paste, spelling)
const rightClick = (e) => e.button === 2 || (!e.button && e.ctrlKey);
let noMark = false, pressed = null;
document.addEventListener('mousedown', (e) => {
  const row = rightClick(e) && e.target.closest?.('.item-row, .task-row'), t = row && e.target.closest('[contenteditable]'); if (!row || (t && t === document.activeElement)) return;
  pressed = e.target; setTimeout(() => { noMark = false; pressed = null; }, 0);
  if (t) { noMark = true; e.preventDefault(); document.activeElement?.blur(); getSelection()?.removeAllRanges(); }
}, true);
// (a text being written is often longer than it is drawn: left, it shrinks, and the rows under it move up before 'contextmenu' comes. The menu
// is for the row that was pressed, not for the one that slid under the pointer; nor does the cursor stay in that one)
document.addEventListener('contextmenu', (e) => {
  const on = pressed; pressed = null; if (!on?.isConnected || on === e.target) return;
  e.stopPropagation(); document.activeElement?.blur(); getSelection()?.removeAllRanges();
  if (!on.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY }))) e.preventDefault();
}, true);
document.addEventListener('selectstart', (e) => { if (noMark) e.preventDefault(); }, true);  // (Safari marks the word under a right click, and with the mark comes the cursor)

// a tap on a link in a text that isn't being edited opens the link instead of editing
const linkTap = (e, el) => {
  const a = e.target.closest('a');
  if (a && document.activeElement !== el) { e.preventDefault(); if (rightClick(e)) return; a.target === '_blank' || /^https?:/.test(a.href) ? openOut(a.href) : (location.hash = a.getAttribute('href')); }
};
// a click beside a web address: the cursor goes to the letter clicked at, although entering the field writes the address out and
// moves the words behind it (with the mouse; a field with other Markdown in it does as before)
const cursorAt = (e, el, raw) => {
  if (TOUCH || e.defaultPrevented || e.button || document.activeElement === el || !el.querySelector('.short-link')) return;
  const r = document.caretRangeFromPoint?.(e.clientX, e.clientY); if (!r || !el.contains(r.startContainer)) return;
  const written = (to) => { const b = document.createRange(); b.selectNodeContents(el); if (to) b.setEnd(to.startContainer, to.startOffset); const f = b.cloneContents();
    for (const a of f.querySelectorAll('.short-link')) if (a.textContent) a.textContent = a.title; for (const p of f.querySelectorAll('p + p')) p.prepend('\n'); return f.textContent; };
  const at = written(r).length; if (written() !== raw) return;
  setTimeout(() => { const g = getSelection(), t = el.firstChild; if (document.activeElement === el && g.isCollapsed && t?.nodeType === 3) g.collapse(t, Math.min(at, t.length)); }, 0);
};
// an address one has typed in, or only entered, stays written out until another page when it takes more lines than its words, as a long
// text stays open (below). Drawn short at once, it pulled the rows below it away under the tap or the scroll that left the field
const writtenOut = new Set(), drawn = (text) => renderInline(vault, text, writtenOut.has(text));
// (tried beside the field, out of the flow: a page scrolled to its end would slip if the field got shorter for a moment)
const asHigh = (el, text) => {
  const c = el.cloneNode(false); c.innerHTML = renderInline(vault, text); if (!c.querySelector('.short-link')) return true;
  Object.assign(c.style, { position: 'absolute', visibility: 'hidden', width: el.offsetWidth + 'px' }); el.after(c); const same = c.offsetHeight === el.offsetHeight; c.remove(); return same;
};
// an item's text: formatted when reading, raw Markdown while editing; links open on tap
// A long one shows three lines (··· shows all of it, without the keyboard). Typed into, it stays open in full when the
// keyboard goes, so nothing jumps (Levin, 29 Nov 2026: scrolling while typing in a long task was janky); open texts
// close again on another page
const shownFull = new Set();
// `stay`: the field stays on the page after saving (the task sheet draws itself again later), so it takes the new text over
function editableText(raw, save, cls = 'item-text', stay = false) {
  const long = raw.length > 70;  // (a shorter one fits its three lines anyway)
  let typing = false;  // (with another program in front, Safari can say twice that the field was left: the second time only the drawn words stand in it, and they went into the file)
  const el = h('div', { class: cls + (long && shownFull.has(raw) ? ' open' : ''), contenteditable: 'plaintext-only', spellcheck: false, html: drawn(raw),
    onmousedown: (e) => { linkTap(e, el); cursorAt(e, el, raw); },
    onfocus: () => { typing = true; if (long) { el.classList.add('open'); shownFull.add(raw); } el.textContent = raw; },
    onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); el.blur(); } },
    onblur: () => { if (!typing) return; typing = false; const v = el.textContent.trim(); if (el.classList.contains('open') && v && v !== raw) shownFull.add(v);
      if (v && !asHigh(el, v)) writtenOut.add(v);
      if (v === raw) el.innerHTML = drawn(raw); else if (stay && v) { raw = save(v) || v; el.innerHTML = drawn(raw); return; } save(v); } });
  return el;
}

// a task's description (the grey lines under it), edited in place like its text (Levin, 9 Nov 2026): its raw lines while
// editing, Return saves (Shift+Return on the Mac starts a line), emptied it goes. Long notes (summaries) each on their own
// line; short ones run together
function editableNotes(notes, save) {
  const raw = notes.map((n) => n.text).join('\n'), block = notes.some((n) => n.text.length > 80);
  let typing = false;  // (as in editableText; and the lines are kept as lines until they are read: left, the field ran them together, and two lines came back as one)
  const shown = () => (block ? notes.map((n) => `<p>${renderInline(vault, n.text)}</p>`).join('') : renderInline(vault, notes.map((n) => n.text).join(' · ')));
  const el = h(block ? 'div' : 'span', { class: 'notes' + (block ? ' notes-block' : ''), contenteditable: 'plaintext-only', spellcheck: false, 'aria-label': 'Description', html: shown(),
    onmousedown: (e) => { linkTap(e, el); cursorAt(e, el, raw); },
    onfocus: () => { typing = true; el.style.whiteSpace = 'pre-wrap'; el.textContent = raw; },
    onkeydown: sendOnEnter(() => el.blur()),
    onblur: () => { if (!typing) return; typing = false; const v = el.innerText.split('\n').map((x) => x.trim()).filter(Boolean).join('\n'); el.style.whiteSpace = ''; if (v === raw.trim()) el.innerHTML = shown(); else save(v); } });
  return el;
}

// a paragraph explaining how a list works (a full sentence, not a heading or a short label like "Serif:")
const isIntro = (text) => text.trim().split(/\n{2,}/).every((p) => !/^#{1,6}\s/.test(p) && p.length > 40 && /[.!?)]$/.test(p.trim()));
// a small (?) that shows an explanation when tapped or hovered, instead of text on the page
function help(text) {
  const b = h('button', { type: 'button', class: 'help', 'aria-label': text, title: text, onclick: (e) => {
    e.stopPropagation(); e.preventDefault();
    const open = $('.help-pop'); open?.remove(); if (open?.__for === b) return;
    const r = b.getBoundingClientRect(), pop = h('div', { class: 'help-pop', role: 'tooltip' }, text);
    pop.__for = b; document.body.append(pop);
    const w = Math.min(300, innerWidth - 24);
    Object.assign(pop.style, { width: w + 'px', left: Math.max(12, Math.min(innerWidth - w - 12, r.left + r.width / 2 - w / 2)) + 'px', top: r.bottom + 8 + scrollY + 'px' });
    setTimeout(() => addEventListener('click', () => pop.remove(), { once: true }), 0);
  } }, '?');
  return b;
}

// ---------- lists ----------
let expanded = null;
function listView(path, text) {
  const segs = md.parseList(text);
  const showDone = doneOpen.has(path);
  const op = (fn) => update(path, fn);
  const at = (it, fn) => op((t) => { const f = md.findItem(t, it); return f ? fn(t, f) : t; });

  const selecting = !!ui.selecting?.[path];
  const sel = (ui.selected ||= {})[path] ||= {};
  const row = (it, depth = 0) => {
    const key = `${path}:${it.line}:${it.text}`;
    const isOpen = expanded === key;
    if (selecting) {  // select mode: tap rows to pick them, then act on all at once
      const on = !!sel[it.text];
      return h('div', { class: 'item' + (on ? ' selected' : ''), style: depth ? `margin-left:${depth * 28}px` : null },
        h('button', { class: 'item-row select-row', onclick: () => { if (on) delete sel[it.text]; else sel[it.text] = true; renderMain(); } },
          h('span', { class: 'sel' + (on ? ' on' : '') }), h('span', { class: 'item-text', html: renderInline(vault, it.text) })),
        it.children.filter((c) => !c.checked || !c.checkbox).map((c) => row(c, depth + 1)));
    }
    const lift = !it.checked && { start: (x, y) => liftRow(path, it, el, x, y), move: moveDrag, end: endDrag };
    const el = h('div', { class: 'item' + (it.checked ? ' done' : '') + (isOpen ? ' expanded' : ''), style: depth ? `margin-left:${depth * 28}px` : null },
      swipe(h('div', { class: 'item-row' },
        lift && dragGrip(lift.start),
        it.checkbox ? checkbox(it.checked, () => at(it, (t, f) => md.toggleItem(t, f.line))) : /\d/.test(it.marker) ? h('span', { class: 'bullet' }, it.marker) : h('span', { class: 'bullet dot' }),
        h('div', { class: 'item-main' },
          textWithVoice(it.text, (v) => { if (!v) at(it, (t, f) => md.deleteItem(t, f)); else if (v !== it.text) at(it, (t, f) => md.setItemText(t, f.line, v)); }),
          // no date label under a task (Levin, 15 Nov 2026); only its time or ↻, if it has one
          (it.time || it.repeat || it.notes.length > 0) && h('div', { class: 'item-sub' },
            (it.time || it.repeat) && h('span', { class: 'due' }, [it.time, it.repeat && '↻'].filter(Boolean).join(' ')),
            it.notes.length > 0 && editableNotes(it.notes, (v) => at(it, (t, f) => md.setItemNotes(t, f, v))))),
        !it.checked && freshText(path, it.text) && h('i', { class: 'item-new', 'aria-label': 'new' }),
        path === INBOX && !it.checked && h('button', { class: 'more file-btn', 'aria-label': 'File into a list', title: 'File into…', onclick: () => openMoveSheet(path, it) }, '⇢'),
        h('button', { class: 'more', 'aria-label': 'Details', onclick: () => openTaskSheet(path, it) }, '···')), {
        lift: lift || null,  // a hold only moves it (Levin, 8 Nov 2026); selecting several is under Select
      }),
      // ticked sub-tasks leave their parent for Completed (as in Google Tasks), unless the parent is done too
      it.children.filter((c) => !c.checked || !c.checkbox || it.checked).map((c) => row(c, depth + 1)),
      // (no "+" under a task's sub-tasks since 3 Dec 2026: Levin, "can we remove all the +? if I want to add a subtask I'll
      // click on the three dots and do it from there"; the ··· sheet has "Add sub-task")
      null);
    el.dataset.depth = depth; el._it = it;  // for dragging
    el.querySelector('.item-row')?.addEventListener('contextmenu', (e) => { if (e.target.closest('[contenteditable]:focus')) return; e.stopPropagation(); taskMenu(e, path, it); });
    return el;
  };

  const live = [], done = [], doneSubs = [];
  let beforeItems = true;  // the stretch above the first item, where tools put a how-to paragraph
  const gather = (it) => { for (const c of it.children || []) { if (c.checkbox && c.checked) doneSubs.push({ c, parent: it.text }); else gather(c); } };
  const usual = [], toBuy = new Set(segs.filter((x) => x.kind === 'item' && x.checkbox && !x.checked).map((x) => x.text.toLowerCase()));
  let inUsual = false;
  for (const s of segs) {
    if (s.kind === 'md') {
      if (path === SHOP && /^#{1,6}\s+usual items\s*$/im.test(s.text.trim())) { inUsual = true; continue; }
      if (path === SHOP && /^#{1,6}\s+to buy\s*$/im.test(s.text.trim())) continue;  // the page is Shopping; its open items are what to buy
      if (!(beforeItems && isIntro(s.text))) live.push(h('div', { class: 'prose list-prose', html: renderMarkdown(vault, s.text) }));
      continue;
    }
    beforeItems = false;
    if (inUsual) { usual.push(s); continue; }  // every usual item stays in sight, also while it is on To buy
    if (s.checked) done.push(s);
    else { live.push(row(s)); gather(s); }
  }
  // Usual items (Levin, 8 Nov 2026): tap one (or its box) and it goes up to To buy, ticked here while it is there; tap
  // again to take it off To buy. It never leaves Usual items. A line of dashes is only a divider.
  // it stays open while you pick several (the page redraws after each tap); you close it yourself
  // Find (Levin, 11 Nov 2026): a field at the top narrows the items as you type, brackets included ("zitrone" finds
  // Citrusfrüchte); umlauts and case don't matter. While you search, the page shows only the field and what it finds,
  // at the top; a tap ticks the item (it goes on To buy) and you stay in the field, its word selected, so the next word
  // you type replaces it. Return takes the first match, or with no match adds what you typed as a new item. The page
  // redraws only when you leave the field, with the field where it was.
  if (usual.length) {
    let find = null;
    const searching = () => find && (document.activeElement === find || usualQ.trim());
    const setMode = () => {  // (leaving the search, the page around comes back with the field kept where it is on screen)
      const l = find?.closest('.list'); if (!l || l.classList.contains('finding') === !!searching()) return;
      const y = find.getBoundingClientRect().top;
      l.classList.toggle('finding', !!searching());
      if (!searching()) scrollBy(0, find.getBoundingClientRect().top - y);
    };
    const tick = (b, u) => {
      const on = b.classList.contains('on');
      update(SHOP, (t) => on ? offToBuy(t, u.text) : shopAdd(t, u.text));
      if (document.activeElement !== find) return;  // (not searching: the page redraws as usual)
      b.classList.toggle('on', !on); b.firstChild.classList.toggle('on', !on);
      b.setAttribute('aria-checked', String(!on)); b.title = on ? 'Add to To buy' : 'Take off To buy';
      find.select();
    };
    const keepFocus = (e) => { if (document.activeElement === find) e.preventDefault(); };  // the keyboard stays up
    const items = usual.map((u) => {
      if (/^[—–-]{3,}$/.test(u.text.trim())) return h('hr', { class: 'usual-rule' });
      const on = toBuy.has(u.text.toLowerCase());
      const b = h('button', { class: 'usual-item' + (on ? ' on' : ''), role: 'checkbox', 'aria-checked': String(on), title: on ? 'Take off To buy' : 'Add to To buy',
        onmousedown: keepFocus, onpointerdown: keepFocus, onclick: () => tick(b, u) },
        h('span', { class: 'check' + (on ? ' on' : ''), 'aria-hidden': 'true' }), h('span', { html: renderInline(vault, u.text) }));
      b.dataset.find = foldFind(u.text);
      return b;
    });
    const addNew = () => {
      const t = usualQ.trim(); if (!t) return;
      update(SHOP, (x) => shopAdd(x, t));
      if (document.activeElement === find) { toast(`Added ${t}`); find.select(); }
    };
    const none = h('button', { class: 'usual-item usual-new', hidden: true, onmousedown: keepFocus, onpointerdown: keepFocus, onclick: () => addNew() }, h('span', { class: 'usual-plus' }, '+'), h('span', {}));
    const filter = () => {
      const q = foldFind(usualQ.trim());
      let hits = 0;
      for (const el of items) {
        if (el.tagName === 'HR') { el.hidden = !!q; continue; }
        el.hidden = !!q && !q.split(/\s+/).every((w) => el.dataset.find.includes(w));
        if (!el.hidden) hits++;
      }
      none.hidden = !q || hits > 0;
      none.lastChild.textContent = `Add “${usualQ.trim()}”`;
    };
    find = h('input', { class: 'usual-find', type: 'search', placeholder: 'Find an item', value: usualQ, autocomplete: 'off', autocorrect: 'off', spellcheck: false,
      enterkeyhint: 'done', 'aria-label': 'Find a usual item',
      onfocus: () => { setMode(); find.scrollIntoView({ block: 'start' }); },
      // leaving the field ends the search: the word goes and the whole list is back (Levin, 13 Nov 2026); Usual items stay open
      onblur: () => { usualQ = ''; find.value = ''; filter(); ui.open['shop:usual'] = true; saveUi(); touchedEl = find; touchedAt = Date.now(); setTimeout(setMode, 0); },  // (the redraw keeps the field in place)
      oninput: (e) => { usualQ = e.target.value; filter(); },
      onkeydown: (e) => {
        if (e.key === 'Escape') { usualQ = ''; e.target.value = ''; filter(); }
        if (e.key !== 'Enter' || !usualQ.trim()) return;
        e.preventDefault();
        const first = items.find((el) => el.tagName === 'BUTTON' && !el.hidden);
        if (first) first.click(); else addNew();
      } });
    filter();
    queueMicrotask(setMode);
    live.push(h('details', { class: 'usual', open: !!ui.open['shop:usual'], ontoggle: (e) => { if (ui.open['shop:usual'] !== e.target.open) { ui.open['shop:usual'] = e.target.open; saveUi(); } } }, h('summary', {}, 'Usual items'),
      find, items, none));
  }
  const nDone = done.length + doneSubs.length;
  // nothing open: the dashed empty box (Levin, 8 Nov 2026: one style for every empty place); with nothing else in the list,
  // its white card goes, so the box stands on the page as everywhere else
  const empty = !live.some((x) => x?.classList?.contains('item'));
  if (empty) {
    const at = live.findIndex((x) => x?.classList?.contains('usual'));
    live.splice(at < 0 ? live.length : at, 0, emptyState(path === SHOP ? 'Nothing to buy' : nDone ? 'All done' : 'Nothing here'));
  }
  const hasCheckboxes = segs.some((s) => s.kind === 'item' && s.checkbox) || !segs.some((s) => s.kind === 'item');

  return h('div', { class: 'list' + (empty && live.length === 1 ? ' list-empty' : '') },
    h('form', { class: 'add-item', onsubmit: (e) => {
      e.preventDefault(); const i = $('input', e.target); const raw = i.value.trim(); if (!raw) return;
      const { text: v, due } = parseCapture(raw);
      op((t) => md.addItem(t, v + (due ? ` 📅 ${due}` : ''), { top: true, checkbox: hasCheckboxes }));
      i.value = ''; setTimeout(() => $('.add-item input')?.focus(), 30);
    } }, h('span', { class: 'plus' }, '+'), h('input', { type: 'text', placeholder: hasCheckboxes ? 'Add a task' : 'Add an item', enterkeyhint: 'done', autocomplete: 'off', 'data-keep': 'add-item' }),
      h('button', { type: 'button', class: 'select-toggle', onclick: () => { (ui.selecting ||= {})[path] = !selecting; ui.selected[path] = {}; renderMain(); } }, selecting ? 'Cancel' : 'Select')),
    live,
    selecting && h('div', { class: 'select-bar' },
      h('span', {}, `${Object.keys(sel).length} selected`),
      h('button', { onclick: () => { const items = pickSelected(path, sel); if (items.length) openMoveSheet(path, items[0], items); } }, 'File into…'),
      h('button', { onclick: () => { const items = pickSelected(path, sel); withUndo(`${items.length} done`, [path], () => { for (const x of items) update(path, (t) => { const f = md.findItem(t, x); return f && !f.checked ? md.toggleItem(t, f.line) : t; }); }); ui.selected[path] = {}; renderMain(); } }, 'Done'),
      h('button', { class: 'danger', onclick: () => { const items = pickSelected(path, sel); withUndo(`${items.length} deleted`, [path], () => { for (const x of [...items].reverse()) update(path, (t) => { const f = md.findItem(t, x); return f ? md.deleteItem(t, f) : t; }); }); ui.selected[path] = {}; renderMain(); } }, 'Delete'),
      h('button', { class: 'sel-close', 'aria-label': 'Stop selecting', onclick: () => { ui.selecting[path] = false; ui.selected[path] = {}; renderMain(); } }, '×')),
    nDone > 0 && h('div', { class: 'completed' },
      h('button', { class: 'completed-head', onclick: () => toggleDone(path) },
        // just the word, thin and grey; the number shows once it is open; no + (Levin, 10 Nov 2026)
        h('span', { class: 'label' }, showDone ? `Completed · ${nDone}` : 'Completed')),
      showDone && done.map((s) => row(s)),
      showDone && doneSubs.map(({ c, parent }) => h('div', { class: 'done-sub' },
        h('div', { class: 'meta' }, 'in ' + parent.replace(/[*_`[\]]/g, '').slice(0, 60)), row(c))),
      showDone && h('button', { class: 'link clear-done', onclick: () => {
        if (!confirm(`Delete ${nDone} completed?`)) return;
        op((t) => {
          // one at a time from the bottom, re-reading after each, so nested ones stay in step
          const lastDone = (nodes) => nodes.reduce((hit, n) => (n.kind === 'item' && lastDone(n.children || [])) || (n.kind === 'item' && n.checkbox && n.checked ? n : null) || hit, null);
          let x = t, it;
          while ((it = lastDone(md.parseList(x)))) x = md.deleteItem(x, it);
          return x;
        });
      } }, 'Clear completed')));
}

// the items picked in select mode, as they are in the file now
function pickSelected(path, sel) {
  const out = [];
  const walk = (nodes) => { for (const n of nodes) { if (n.kind === 'item' && sel[n.text]) out.push(n); walk(n.children || []); } };
  walk(md.parseList(vault.read(path) || ''));
  return out;
}

// ---------- trackers ----------
const isDateCol = (c) => /^(date|datum|day of|tag)$/i.test(c.trim()) || /date|datum/i.test(c);
const isWeekdayCol = (c) => /^(weekday|wochentag|day|tag)$/i.test(c.trim());
const WD_DE = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];

// the Sauna Log (Levin, 15 Nov 2026: "it looks like the Excel formatting in Markdown … on the phone all the lines are
// broken"): one card a visit, newest first: the day and the times, then each person with the saunas in the order they
// went (✱ an Aufguss) and the rating, the comment under it in grey. The table stays in the file; a tap on a card edits
// that visit, and "Edit as text" edits the table itself.
const SAUNA = 'Trackers/Sauna Log.md';
// a new visit (Levin, 16 Nov 2026: "I need a way of adding new entries"): the place, the day and the times, then each
// person with the saunas in the order they went (tap them in order; ✱ marks the last one as an Aufguss), the rating and a
// comment. It writes one row a person into that place's table, as the Excel had them; the weekday and number come by
// themselves.
const WEEKDAY_DE = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const SAUNA_FIXED = ['amount', 'date', 'weekday', 'person', 'entry', 'exit', 'rating', 'comments'];
// the visits in one place's table: the rows of one visit share its number (or, without numbers, the day and time).
// Each person keeps the cells of its row, so an edit finds that very row again and changes only what was changed.
function saunaVisits(t) {
  const col = (name) => t.header.findIndex((x) => x.trim().toLowerCase() === name);
  const saunas = t.header.map((x, i) => ({ name: x.trim(), i })).filter((x) => !SAUNA_FIXED.includes(x.name.toLowerCase()));
  const cell = (r, name) => (col(name) >= 0 ? (r.cells[col(name)] || '').trim() : '');
  const visits = [];
  for (const r of t.rows) {
    const key = (cell(r, 'amount') || '') + '|' + cell(r, 'date') + '|' + cell(r, 'entry');
    let v = visits.find((x) => x.key === key);
    if (!v) visits.push(v = { key, place: t.heading, n: cell(r, 'amount'), date: cell(r, 'date'), from: cell(r, 'entry'), to: cell(r, 'exit'), people: [] });
    const route = [];
    for (const s of saunas) for (const bit of (r.cells[s.i] || '').split(',')) {
      const m = bit.trim().match(/^(\d+)(\*?)$/);
      if (m) route.push({ at: +m[1], name: s.name, aufguss: !!m[2] });
    }
    route.sort((a, b) => a.at - b.at);
    v.people.push({ who: cell(r, 'person'), rating: cell(r, 'rating'), comment: cell(r, 'comments'), route, cells: r.cells });
  }
  return visits;
}
// a sauna's cell for one person: where it came in their order ("1", "2*" for an Aufguss, "1, 3" for twice), else "/"
const saunaCell = (p, name) => { const at = p.route.map((r, i) => (r.name === name ? `${i + 1}${r.aufguss ? '*' : ''}` : null)).filter(Boolean); return at.length ? at.join(', ') : '/'; };
// a visit is edited in the same sheet (Levin, 11 Dec 2026: "i want the ability to edit sauna log"): a tap on its card
// opens it filled in; Save writes back only what was changed, in the same rows; ⌫ deletes the visit (Undo brings it back)
function openSaunaNew(path, visit = null) {
  $('.sheet-back')?.remove();
  const tables = md.parseTables(vault.read(path) || '').filter((t) => t.heading);
  if (!tables.length) return;
  const saunasOf = (t) => t.header.map((x) => x.trim()).filter((x) => !SAUNA_FIXED.includes(x.toLowerCase()));
  const now = new Date();
  const blank = (x) => (x === '/' ? '' : x || '');
  const v = visit
    ? { place: visit.place, date: visit.date, from: blank(visit.from), to: blank(visit.to),
      people: visit.people.map((p) => {
        const q = { who: p.who, rating: blank(p.rating), comment: p.comment, route: p.route.map((r) => ({ name: r.name, aufguss: r.aufguss })), cells: p.cells };
        q.was = { who: q.who, rating: q.rating, comment: q.comment, route: JSON.stringify(q.route) };
        return q;
      }) }
    : { place: tables[0].heading, date: iso(now), from: '', to: '',
      people: [{ who: 'Levin', rating: '', comment: '', route: [] }, { who: 'Smi', rating: '', comment: '', route: [] }] };
  if (!visit && drafts.sauna) { Object.assign(v, drafts.sauna); delete drafts.sauna; }
  const close = () => back.remove();
  const filledIn = (p) => p.rating.trim() || p.comment.trim() || p.route.length;
  // closed before it could be saved: what was filled in waits for the next time (a new visit only)
  const keep = () => { if (!visit && (v.from || v.to || v.people.some(filledIn))) drafts.sauna = v; close(); };
  const body = h('div', { class: 'log-body' });
  const input = (label, value, set, cls = '', type = 'text') => {
    const el = h('input', { class: 'log-field ' + cls, type, value, placeholder: label, 'aria-label': label, oninput: (e) => set(e.target.value) });
    el.value = value; return el;
  };
  // the comment grows with its text, so a long one can be read and changed whole (a table cell holds one line: Return saves)
  const comment = (p) => {
    const el = h('textarea', { class: 'log-field', rows: 1, placeholder: 'Comment (optional)', 'aria-label': 'Comment', enterkeyhint: 'done',
      oninput: (e) => { p.comment = e.target.value.replace(/\s*\n\s*/g, ' '); grow(e.target); } });
    el.value = p.comment; requestAnimationFrame(() => grow(el));
    return el;
  };
  const draw = () => {
    const t = tables.find((x) => x.heading === v.place) || tables[0], saunas = saunasOf(t);
    body.replaceChildren(...[
      // (an existing visit stays at its place)
      !visit && h('div', { class: 'quick-chips' }, tables.map((x) => h('button', { type: 'button', class: 'chip' + (x.heading === v.place ? ' on' : ''), onclick: () => { v.place = x.heading; v.people.forEach((p) => { p.route = []; }); draw(); } }, x.heading))),
      h('div', { class: 'log-row sauna-times' }, input('Day', v.date, (x) => { v.date = x; }, '', 'date'), input('In', v.from, (x) => { v.from = x; }, '', 'time'), input('Out', v.to, (x) => { v.to = x; }, '', 'time')),
      v.people.map((p, pi) => h('div', { class: 'sauna-new-person' },
        h('div', { class: 'log-row' }, input('Who', p.who, (x) => { p.who = x; }), input('Rating', p.rating, (x) => { p.rating = x; }, 'sauna-rate', 'text')),
        h('div', { class: 'sauna-route-pick' },
          h('div', { class: 'sauna-route-now' }, p.route.length ? p.route.map((r) => r.name + (r.aufguss ? ' ✱' : '')).join(' → ') : 'Tap the saunas in the order you went'),
          h('div', { class: 'quick-chips' },
            saunas.map((s) => h('button', { type: 'button', class: 'chip', onclick: () => { p.route.push({ name: s, aufguss: false }); draw(); } }, s)),
            p.route.length > 0 && h('button', { type: 'button', class: 'chip' + (p.route.at(-1).aufguss ? ' on' : ''), title: 'The last one was an Aufguss', onclick: () => { p.route.at(-1).aufguss = !p.route.at(-1).aufguss; draw(); } }, '✱ Aufguss'),
            p.route.length > 0 && h('button', { type: 'button', class: 'chip', onclick: () => { p.route.pop(); draw(); } }, '⌫'),
            pi > 0 && v.people[0].route.length > 0 && !p.route.length && h('button', { type: 'button', class: 'chip', onclick: () => { p.route = v.people[0].route.map((r) => ({ ...r })); draw(); } }, `Same as ${v.people[0].who || 'above'}`))),
        comment(p),
        v.people.length > 1 && h('button', { type: 'button', class: 'link log-add', onclick: () => { v.people.splice(pi, 1); draw(); } }, 'Remove this person'))),
      h('button', { type: 'button', class: 'link log-add', onclick: () => { v.people.push({ who: '', rating: '', comment: '', route: [] }); draw(); } }, '+ Add a person')].flat().filter(Boolean));
  };
  // a new row for one person: every column filled from the sheet; the weekday comes by itself
  const rowCells = (t, p, amount) => {
    const day = new Date(v.date + 'T12:00');
    return t.header.map((hd) => {
      const k = hd.trim().toLowerCase();
      if (k === 'amount') return String(amount);
      if (k === 'date') return v.date;
      if (k === 'weekday') return WEEKDAY_DE[day.getDay()];
      if (k === 'person') return p.who.trim();
      if (k === 'entry') return v.from || '/';
      if (k === 'exit') return v.to || '/';
      if (k === 'rating') return p.rating.trim() || '/';
      if (k === 'comments') return p.comment.trim();
      return saunaCell(p, hd.trim());
    });
  };
  // in date order: a visit added later for an earlier day goes in its place, not at the end
  const inOrder = (t2, cells) => {
    const cur = md.parseTables(t2).find((x) => x.heading === v.place);
    const dc = cur.header.findIndex((x) => x.trim().toLowerCase() === 'date');
    const after = dc < 0 ? null : cur.rows.filter((r) => (r.cells[dc] || '').trim() <= v.date).at(-1);
    return dc >= 0 && after !== cur.rows.at(-1) ? (after ? md.insertRowAfter(t2, after, cells) : md.insertRowAfter(t2, null, cells, cur)) : md.addRow(t2, cur, cells);
  };
  const saveNew = () => {
    document.activeElement?.blur?.();
    // a person with nothing filled in (the preset second name) is left out (Levin, 24 Nov 2026: empty "Smi" rows); a sheet
    // closed with nothing filled in writes nothing at all (11 Dec 2026: closing it untouched had written an empty "Levin")
    const named = v.people.filter((p) => p.who.trim());
    const filled = named.filter(filledIn);
    const people = filled.length ? filled : v.from || v.to ? named.slice(0, 1) : [];
    if (!people.length || !/^\d{4}-\d{2}-\d{2}$/.test(v.date)) { keep(); return; }
    update(path, (text) => {
      let t2 = text;
      const t = md.parseTables(t2).find((x) => x.heading === v.place);
      if (!t) return text;
      const col = (n) => t.header.findIndex((x) => x.trim().toLowerCase() === n);
      const nums = col('amount') >= 0 ? t.rows.map((r) => parseInt(r.cells[col('amount')], 10)).filter((n) => !isNaN(n)) : [];
      const amount = nums.length ? Math.max(...nums) + 1 : 1;
      for (const p of people) t2 = inOrder(t2, rowCells(t, p, amount));
      return t2;
    });
    close();
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const tableNow = (t2) => md.parseTables(t2).find((x) => x.heading === v.place);
  const rowOf = (t2, cells) => tableNow(t2)?.rows.find((r) => same(r.cells, cells));
  const saveEdit = () => {
    document.activeElement?.blur?.();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v.date)) v.date = visit.date;  // (a day cleared by mistake stays as it was)
    const dayMoved = v.date !== visit.date, inMoved = v.from !== blank(visit.from), outMoved = v.to !== blank(visit.to);
    const routeMoved = (p) => JSON.stringify(p.route) !== p.was.route;
    // an existing row: only the columns that were changed are written, the rest stays exactly as it was
    const edited = (t, p, cur) => t.header.map((hd, i) => {
      const k = hd.trim().toLowerCase(), c = cur[i] ?? '';
      if (k === 'amount') return c;
      if (k === 'date') return dayMoved ? v.date : c;
      if (k === 'weekday') return dayMoved ? WEEKDAY_DE[new Date(v.date + 'T12:00').getDay()] : c;
      if (k === 'entry') return inMoved ? v.from || '/' : c;
      if (k === 'exit') return outMoved ? v.to || '/' : c;
      if (k === 'person') return p.who.trim() && p.who !== p.was.who ? p.who.trim() : c;
      if (k === 'rating') return p.rating !== p.was.rating ? p.rating.trim() || '/' : c;
      if (k === 'comments') return p.comment !== p.was.comment ? p.comment.trim() : c;
      return routeMoved(p) ? saunaCell(p, hd.trim()) : c;
    });
    const gone = visit.people.filter((o) => !v.people.some((p) => p.cells === o.cells));
    update(path, (text) => {
      let t2 = text, last = null;
      // (a row changed on another device meanwhile is not found by its cells, and is left as it is)
      for (const o of gone) { const r = rowOf(t2, o.cells); if (r) t2 = md.deleteRow(t2, r); }
      for (const p of v.people) {
        const t = tableNow(t2); if (!t) return text;
        if (p.cells) {
          const r = rowOf(t2, p.cells); if (!r) continue;
          const cells = edited(t, p, r.cells);
          if (!same(cells, r.cells)) t2 = md.setRow(t2, r, cells);
          last = cells;
        } else if (p.who.trim() && filledIn(p)) {
          // someone added to the visit: right under its rows, with its number
          const cells = rowCells(t, p, visit.n || ''), after = last && rowOf(t2, last);
          t2 = after ? md.insertRowAfter(t2, after, cells) : inOrder(t2, cells);
          last = cells;
        }
      }
      return t2;
    });
    close();
  };
  const save = visit ? saveEdit : saveNew;
  const remove = () => {
    close();
    withUndo('Deleted', [path], () => update(path, (text) => { let t2 = text; for (const o of visit.people) { const r = rowOf(t2, o.cells); if (r) t2 = md.deleteRow(t2, r); } return t2; }));
  };
  const back = h('div', { class: 'sheet-back', onclick: (e) => { if (e.target === back) save(); } },
    h('div', { class: 'sheet log-sheet', role: 'dialog', 'aria-label': visit ? 'Visit' : 'New visit' },
      h('div', { class: 'log-head' }, visit ? `Visit${visit.n ? ' #' + visit.n : ''} · ${visit.place}` : 'New visit'),
      body,
      h('div', { class: 'ts-bar' },
        visit && h('button', { type: 'button', class: 'ts-btn danger', 'aria-label': 'Delete this visit', title: 'Delete this visit', onclick: remove }, '⌫'),
        h('button', { type: 'button', class: 'send', 'aria-label': 'Save and go back', title: 'Save and go back', onclick: save }, h('span', { class: 'pg-icon', 'aria-hidden': 'true', html: pix(ICONS.enter) })))));
  draw();
  document.body.append(back);
  requestAnimationFrame(() => { const sh = $('.log-sheet', back); if (sh && isMobile()) sh.style.height = sh.getBoundingClientRect().height + 'px'; });
}
function saunaView(path, text) {
  const tables = md.parseTables(text);
  const intro = text.slice(md.splitFrontmatter(text).bodyStart).split('\n').filter((l) => !/^\s*\|/.test(l) && !/^#/.test(l)).join('\n').trim();
  const fmtDay = (d) => { const x = new Date(d + 'T12:00'); return isNaN(x) ? d : x.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }); };
  // a tap on a visit opens it to edit (not a tap on a link in its comment, nor the end of selecting its text)
  const open = (e, v) => { if (e.target.closest('a') || !(getSelection()?.isCollapsed ?? true)) return; openSaunaNew(path, v); };
  return h('div', { class: 'sauna' },
    intro && h('div', { class: 'sauna-intro', html: renderInline(vault, intro.replace(/\\\*/g, '✱')) }),
    tables.map((t) => h('section', { class: 'sauna-place' }, t.heading && h('h2', { class: 'sauna-head' }, t.heading),
      // newest day first, whatever order they were written in (Levin, 24 Nov 2026)
      saunaVisits(t).reverse().sort((a, b) => (b.date || '').localeCompare(a.date || '') || (parseFloat(b.n) || 0) - (parseFloat(a.n) || 0)).map((v) => h('div', {
        class: 'sauna-visit' + (t.heading ? ' sauna-tap' : ''), role: t.heading ? 'button' : null, tabindex: t.heading ? '0' : null,
        onclick: t.heading ? (e) => open(e, v) : null, onkeydown: t.heading ? (e) => { if (e.key === 'Enter') open(e, v); } : null },
        h('div', { class: 'sauna-when' }, h('span', {}, fmtDay(v.date)), h('span', { class: 'sauna-time' }, [v.from, v.to].filter((x) => x && x !== '/').join('–')), v.n && h('span', { class: 'sauna-n' }, `#${v.n}`)),
        v.people.map((p) => h('div', { class: 'sauna-person' },
          h('div', { class: 'sauna-line' }, h('span', { class: 'sauna-who' }, p.who), p.rating && p.rating !== '/' && h('span', { class: 'sauna-rating' }, p.rating)),
          p.route.length > 0 && h('div', { class: 'sauna-route' }, p.route.map((x) => x.name + (x.aufguss ? ' ✱' : '')).join(' → ')),
          p.comment && h('div', { class: 'sauna-comment', html: renderInline(vault, p.comment) }))))))));
}
function trackerView(path, text) {
  const tables = md.parseTables(text);
  const op = (fn) => update(path, fn);
  const intro = text.slice(md.splitFrontmatter(text).bodyStart).split('\n').filter((l) => !/^\s*\|/.test(l) && !/^#/.test(l)).join('\n').trim();
  if (!tables.length) {
    return h('div', {}, intro && h('div', { class: 'prose', html: renderMarkdown(vault, intro) }),
      h('button', { class: 'link', onclick: () => {
        const cols = prompt('Columns, separated by commas', 'Date, Note'); if (!cols) return;
        const c = cols.split(',').map((s) => s.trim()).filter(Boolean);
        op((t) => t.trimEnd() + `\n\n${md.joinRow(c)}\n${md.joinRow(c.map(() => '---'))}\n`);
      } }, 'Start a table'));
  }
  // a one-line note (like "* denotes Aufguss") is a slim line under the first table's numbers, not a card of its own
  const slim = intro && !intro.includes('\n') && intro.length < 140;
  return h('div', { class: 'tracker' },
    intro && !slim && h('div', { class: 'prose', html: renderMarkdown(vault, intro) }),
    tables.map((tb, ti) => trackerTable(path, tb, ti, tables.length, ti === 0 && slim ? intro : null)));
}

function trackerTable(path, tb, ti, nTables, note = null) {
  const op = (fn) => update(path, fn);
  const dateIdx = tb.header.findIndex(isDateCol);
  const wdIdx = tb.header.findIndex(isWeekdayCol);
  const now = new Date(), y = String(now.getFullYear()), ym = iso(now).slice(0, 7);
  const dates = new Set(tb.rows.map((r) => r.cells[dateIdx]).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '')));
  const ds = [...dates];
  // standing payments: with an Amount and a Cycle column, show what it all costs
  const amtIdx = tb.header.findIndex((c) => /^(amount|betrag|price|preis|cost|kosten)$/i.test(c.trim()));
  const cycIdx = tb.header.findIndex((c) => /^(cycle|interval|rhythmus|turnus)$/i.test(c.trim()));
  const PER_MONTH = { daily: 30.44, weekly: 4.35, monthly: 1, quarterly: 1 / 3, yearly: 1 / 12, annually: 1 / 12,
    täglich: 30.44, wöchentlich: 4.35, monatlich: 1, quartalsweise: 1 / 3, jährlich: 1 / 12 };
  let costs = null;
  if (amtIdx >= 0 && cycIdx >= 0) {
    let month = 0, cur = '';
    for (const r of tb.rows) {
      const m = (r.cells[amtIdx] || '').match(/([A-Za-z€$£]*)\s*([\d'.,]+)/);
      const f = PER_MONTH[(r.cells[cycIdx] || '').trim().toLowerCase()];
      if (!m || !f) continue;
      cur ||= m[1];
      month += Number(m[2].replace(/'/g, '').replace(',', '.')) * f;
    }
    const fmt = (n) => `${cur ? cur + ' ' : ''}${n.toFixed(2)}`;
    costs = [['Per month', fmt(month)], ['Per year', fmt(month * 12)]];
  }
  if (costs) return paymentsTable(path, tb, ti, costs);
  const stats = costs || dateIdx >= 0 && [
    ['This month', ds.filter((d) => d.startsWith(ym)).length],
    ['This year', ds.filter((d) => d.startsWith(y)).length],
    ['All', ds.length],
  ];

  // prefill: today's date, its weekday (in the language the column already uses), next running number
  const last = tb.rows.at(-1)?.cells || [];
  const german = tb.rows.some((r) => WD_DE.includes(r.cells[wdIdx]));
  const prefill = tb.header.map((c, i) => {
    if (i === dateIdx) return iso(now);
    if (i === wdIdx) return german ? WD_DE[now.getDay()] : weekday(iso(now));
    const nums = tb.rows.map((r) => Number(r.cells[i])).filter((n) => Number.isInteger(n) && n > 0);
    if (nums.length > 3 && nums.length >= tb.rows.length * 0.4 && /^(#|nr\.?|no\.?|amount|count|n)$/i.test(c.trim())) {
      // a second row for the same day (e.g. the other person) keeps the session number
      return last[dateIdx] === iso(now) && last[i] ? last[i] : String(Math.max(...nums) + 1);
    }
    return '';
  });
  const formKey = `${path}#${ti}`;
  const entryOpen = !!ui.entryOpen?.[formKey];
  const toggleEntry = () => { (ui.entryOpen ||= {})[formKey] = !entryOpen; saveUi(); renderMain(); };
  const form = entryOpen ? h('form', { class: 'entry', onsubmit: (e) => {
    e.preventDefault();
    const cells = [...e.target.querySelectorAll('input')].map((i) => i.value.trim());
    // only the prefilled date, weekday and number: nothing to add yet
    if (!cells.some((c, i) => c && c !== prefill[i])) return;
    op((t) => { const fresh = md.parseTables(t)[ti]; return fresh ? md.addRow(t, fresh, cells) : t; });
    ui.entryOpen[formKey] = false; saveUi();
  } },
    h('div', { class: 'entry-fields' }, tb.header.map((c, i) => h('label', {}, h('span', {}, c || ' '),
      h('input', { type: i === dateIdx ? 'date' : 'text', value: prefill[i], name: `${formKey}-${i}`, autocomplete: 'off', enterkeyhint: 'next' })))),
    h('div', { class: 'entry-buttons' },
      h('button', { class: 'primary', type: 'submit' }, 'Add entry'),
      h('button', { type: 'button', onclick: toggleEntry }, 'Cancel')))
    : null;

  // long text (comments, notes) goes on its own line under the row, so the table never runs off to the right
  const avgLen = (i) => tb.rows.reduce((n, r) => n + (r.cells[i] || '').length, 0) / (tb.rows.length || 1);
  const noteIdx = tb.header.map((c, i) => i).filter((i) => /^(comments?|notes?|kommentare?|bemerkungen?|notiz(en)?)$/i.test(tb.header[i].trim()) || avgLen(i) > 30);
  const cols = tb.header.map((c, i) => i).filter((i) => !noteIdx.includes(i));

  const limit = ui.showAll?.[formKey] ? Infinity : 60;
  const rows = [...tb.rows].reverse();
  return h('section', { class: 'tracker-table' },
    (tb.heading || nTables > 1) && h('h2', { class: 'label big' }, tb.heading || `Table ${ti + 1}`),
    stats && h('div', { class: 'stats' }, stats.map(([k, v]) => h('div', { class: 'stat' }, h('span', { class: 'stat-n' }, v), h('span', { class: 'meta' }, k)))),
    note && h('p', { class: 'tracker-note', html: renderInline(vault, note) }),
    form,
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, cols.map((i) => h('th', {}, tb.header[i])), h('th', {}))),
      h('tbody', {}, rows.slice(0, limit).flatMap((r) => {
        const notes = noteIdx.map((i) => r.cells[i]).filter((c) => c && c.trim() && c.trim() !== '/');
        return [h('tr', { class: notes.length ? 'has-note' : '' },
        cols.map((i) => h('td', { html: renderInline(vault, r.cells[i] || '') })),
        h('td', { class: 'row-actions' },
          h('button', { title: 'Edit row', onclick: () => {
            const v = prompt('Edit row (cells separated by |)', r.cells.join(' | ')); if (v == null) return;
            op((t) => md.setRow(t, r, v.split('|').map((s) => s.trim())));
          }, 'aria-label': 'Edit row', class: 'icon-btn' }, '✎'),
          h('button', { class: 'icon-btn danger', title: 'Delete row', 'aria-label': 'Delete row', onclick: () => { if (confirm('Delete this row?')) op((t) => md.deleteRow(t, r)); } }, '×'))),
        notes.length > 0 && h('tr', { class: 'note-row' }, h('td', { colspan: cols.length + 1 },
          h('div', { class: 'row-note', title: 'Show all', onclick: (e) => e.currentTarget.classList.toggle('open'), html: renderInline(vault, notes.join(' · ')) })))];
      })))),
    rows.length > limit && h('button', { class: 'link', onclick: () => { (ui.showAll ||= {})[formKey] = true; renderMain(); } }, `Show all ${rows.length}`));
}


// ---------- Lab: what Stella and the pipelines are doing ----------
const SPRITES = { 'stella-idle': 4, 'stella-think': 4, 'stella-type': 4, 'stella-write': 4, 'stella-walk-left': 4, 'stella-walk-right': 4 };
const stationSprite = (name) => {
  const n = name.toLowerCase();
  return n.includes('ohara') ? 'ohara' : n.includes('punk') ? 'punk-records' : n.includes('paper') ? 'paper-architect'
    : n.includes('museum') ? 'museum' : n.includes('codex') ? 'codex' : n.includes('zotero') ? 'zotero'
    : n.includes('flame') ? 'mother-flame' : 'egghead';
};
const quiet = (state) => !state || /^(idle|done|waiting|ran\b.*|—|-)$/i.test(state);

function readActivity() {
  const t = vault.read(ACTIVITY) || '';
  const fm = md.splitFrontmatter(t);
  // a line per station ("- Name | state | detail"); indented lines under it say more (shown when it is tapped)
  const rows = [];
  for (const l of t.slice(fm.bodyStart).split('\n')) {
    const top = l.match(/^[-*]\s+(.+)$/), sub = l.match(/^\s+(?:[-*]\s+)?(\S.*)$/);
    if (top) { const [name, state = '', detail = ''] = top[1].split('|').map((x) => x.trim()); rows.push({ name, state, detail, more: [] }); }
    else if (sub && rows.length) rows[rows.length - 1].more.push(sub[1]);
  }
  const stella = rows.find((r) => /^stella$/i.test(r.name));
  // the Lab shows the two pipelines, always in this order (Levin, 8 Nov 2026: no Museum, no Paper Architect), and Mother
  // Flame beside them since 29 Nov 2026 (Levin: "when you click on Stella or Punk Records or Motherflame or Library of
  // Ohara")
  const stations = ['Library of Ohara', 'Punk Records', 'Mother Flame'].map((name) => rows.find((r) => r.name.toLowerCase() === name.toLowerCase()) || { name, state: '', detail: '', more: [] });
  return { updated: fm.data.updated, stella, stations };
}

// tapping Stella or a station: what exactly is going on, and what came of it lately
// "16:28" today, "7 Nov 16:28" before (a time as Stella writes it: 2026-11-08 16:28 or 2026-11-08T16:28)
const when = (x) => { const d = x.slice(0, 10), t = x.slice(11, 16); return d === iso(new Date()) ? t : `${new Date(d + 'T12:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${t}`; };
// Stella's nightly report in parts: "**Filed:** …" becomes { label: 'Filed', text: '…' }; lines without a label join the part above
function reportParts(body) {
  const parts = [];
  for (const para of body.split(/\n\s*\n/)) {
    const bits = para.split(/\*\*([^*]+?):\*\*/);
    if (bits[0].trim()) { if (parts.length) parts.at(-1).text += '\n' + bits[0].trim(); else parts.push({ label: '', text: bits[0].trim() }); }
    for (let k = 1; k < bits.length; k += 2) parts.push({ label: bits[k].trim(), text: (bits[k + 1] || '').trim() });
  }
  return parts.filter((x) => x.text);
}
// the first sentence ("et al. 2026" is not an end: a sentence ends before a capital letter)
const firstSentence = (t) => { const m = t.replace(/\n[\s\S]*/, '').match(/^[\s\S]*?[.!?](?=\s+[A-Z(]|$)/); return m ? m[0] : t.split('\n')[0]; };
// one row: its name small and grey in front, one line of text; a tap shows all of it (Levin, 11 Nov 2026: "way too much
// text"; everything of Stella's at a glance)
function reportRow(part) {
  // no dots (Levin, 11 Nov 2026): the first sentence in full; what follows opens under it with the small arrow
  const text = part.text[0].toUpperCase() + part.text.slice(1);
  // condensed: of a first sentence with a colon, only what comes before it ("One work was added"); the rest opens under it
  let short = firstSentence(text), more = text.slice(short.length).trim();
  const colon = short.indexOf(': ');
  if (colon > 8) { more = (short.slice(colon + 2).replace(/^./, (c) => c.toUpperCase()) + ' ' + more).trim(); short = short.slice(0, colon) + '.'; }
  const row = h('div', { class: 'act-row' + (more ? ' has-more' : ''), onclick: () => more && row.classList.toggle('open') },
    part.label && h('span', { class: 'act-label', title: part.label }, shortLabel(part.label)),
    h('span', { class: 'act-text' }, h('span', { class: 'act-short', html: renderInline(vault, short) }),
      more && h('div', { class: 'act-rest', html: renderMarkdown(vault, more) })),
    more && h('span', { class: 'act-caret', 'aria-hidden': 'true' }));
  return row;
}
// the grey name in front of a row: a word or two, never more than two lines (Levin, 29 Nov 2026: "these texts in grey
// should be much more minimal and never take up more than two rows"); brackets go, long names get a short word
const LABEL_WORDS = { 'journal watch and citation alerts': 'Journals', 'journal watch': 'Journals', 'citation alerts': 'Alerts',
  'citation update': 'Citations', 'answer passed on': 'Answers', 'answers passed on': 'Answers', 'answer received': 'Answers',
  'quality sweep': 'Sweep', 'overview entries': 'Overviews', 'reading lists': 'Reading', 'nightly jobs': 'Jobs',
  'library index': 'Library', 'open to-dos': 'To-dos', 'books route': 'Books', 'downloads intake': 'Downloads' };
const shortLabel = (l) => {
  const k = String(l || '').replace(/\s*\([^)]*\)/g, '').trim();
  return LABEL_WORDS[k.toLowerCase()] || (k.length <= 11 || /^\d/.test(k) ? k : k.split(/\s+/)[0]);
};
const actBox = (head, side, kids) => h('section', { class: 'agenda act-box' },
  head && h('div', { class: 'agenda-head' }, head, side && h('span', { class: 'act-when' }, side)), kids);
// the nightly reports, newest first: { date: '11 Nov', parts }
function reports(n = 7) {
  const year = new RegExp(` ${new Date().getFullYear()}\\b`);
  return (vault.read('System/Stella.md') || '').split(/\n(?=## )/).filter((x) => x.startsWith('## ')).slice(0, n).map((x) => ({
    date: (x.match(/^## (.*)/)?.[1] || '').replace(/\s*\(.*$/, '').replace(year, ''),
    nightly: /^## [^\n]*nightly run/i.test(x),  // (the day's own heading holds only the hourly beats and checks)
    parts: reportParts(x.replace(/^## .*\n?/, '')) }));
}

// the report at a glance: short names, and the three small counts in one row
const SHORT_LABELS = { 'nightly jobs': 'Jobs', 'reading lists': 'Reading', 'library index': 'Library', 'open to-dos': 'To-dos' };
function glance(parts) {
  const small = parts.filter((x) => /^(asked|open to-dos|messages)$/i.test(x.label));
  // (a part that only says nothing happened is left out: "nothing ticked")
  const out = parts.filter((x) => !small.includes(x) && !/^library index$/i.test(x.label) && !/^nothing\b[^.]{0,30}\.?$/i.test(x.text)).map((x) => ({ ...x, label: SHORT_LABELS[x.label.toLowerCase()] || x.label }));
  // "12 to-dos · 11 messages" (and a question asked, if one was)
  const num = (re) => small.find((x) => re.test(x.label))?.text.match(/\d+/)?.[0];
  const asked = small.find((x) => /^asked$/i.test(x.label))?.text;
  const open = [asked && !/^nothing/i.test(asked) && `asked ${asked.replace(/\.$/, '')}`, num(/to-dos/i) && `${num(/to-dos/i)} to-dos`, num(/messages/i) && `${num(/messages/i)} messages`].filter(Boolean);
  if (open.length) out.push({ label: 'Open', text: open.join(' · ') });
  return out;
}
// tapping Stella or a station (Levin, 11 Nov 2026): what it is doing now, then what the reports say about it, a line a
// row; no report time (the Lab says it); no taller than the ≡ menu
// the sheet for Stella or a station: what it is doing now, then what the reports say about it
// a report part or sentence that only says nothing happened
const DULL = /^(nothing\b|no work needed|no new (paper|work|file)s? (was|were) in\b|downloads was empty|the museum refresh ran without errors\.?$|no extraction is running now\.?$)/i;
const DULL_LEAD = /^((no extraction is running now|an extraction is running, so no new (one|extraction) started|the re-extraction queue is empty|downloads was empty|nothing was filed[^.]*)\.\s*)+/i;
function actSheet(row, close) {
  const name = row.name.toLowerCase(), stella = name === 'stella';
  const runs = reports(), last = runs.find((r) => r.nightly) || runs[0];
  const busy = !quiet(row.state);
  const state = busy ? (stella ? `At ${row.state}` : row.state[0].toUpperCase() + row.state.slice(1)) : 'Idle';
  let boxes;
  if (stella) {
    const hl = health(), bits = (hl?.line || '').replace(/^Stella( needs you)?:\s*/i, '').split(/\s+·\s+|;\s+/).filter(Boolean);  // (Stella also joins with "; ")
    const beat = heartbeats()[0];
    const beatText = beat && (beat.state === 'running' ? `hourly run going since ${when(beat.start)}` : beat.state === 'stuck' ? `last hourly run stopped (${when(beat.start)})` : `last hourly run ${when(beat.end || beat.start)} ✓`);
    boxes = [
      (bits.length || beat) && actBox('', '', (() => {
        const line = (beatPart) => [busy && state, ...bits.map((b) => b.replace(/^Claude usage/i, 'Claude')), beatPart].filter(Boolean).join(' · ').replace(/^./, (c) => c.toUpperCase());
        const el = fitLine([line(beatText?.replace(/^last /, '')), line(beatText?.replace(/^(last )?hourly run (going since )?/, '')), line(null)]);
        return h('a', { class: 'act-row act-health', href: '#/heartbeat', onclick: close }, el);
      })()),
      ...labBoxes('stella'),  // what runs now, and two weeks in figures and bars (29 Nov 2026)
      // last night's run, without what the two stations show (Filed, Pipeline) and without parts that only say nothing
      // happened (Levin, 22 Nov 2026: "Re-add some interesting information ... no duplication")
      (() => { const ps = last ? glance(last.parts).filter((x) => !/^(filed|pipeline)$/i.test(x.label) && !DULL.test(x.text)) : [];
        return actBox('Last night', last && h('a', { class: 'act-all', href: fileHref('System/Stella.md'), onclick: close }, `${last.date} · all reports →`), ps.length ? ps.map(reportRow) : emptyState(last ? 'A quiet night' : 'No report yet')); })(),
      // the nights before: one line each, what was worth noting (new Zotero records, what waits for Levin, a question
      // asked); nothing the stations or the lines above show (Levin, 22 Nov 2026: "a bit more interesting information")
      (() => {
        const rows = runs.filter((r) => r.nightly && r !== last).map((r) => {
          const p = ['zotero', 'waiting', 'asked', 'nightly jobs'].map((k) => r.parts.find((x) => x.label.toLowerCase() === k)).find((x) => x && !DULL.test(x.text));
          if (!p) return null;
          // new Zotero records by name: "Hurd 1999 and Yankah 2026 went into Zotero." (the report's sentences open under it)
          const names = p.label.toLowerCase() === 'zotero' && [...p.text.matchAll(/([A-Z][\p{L}'’-]+(?: and others| and [A-Z][\p{L}'’-]+)? \d{4})\s*\(/gu)].map((m) => m[1].replace(' and others', ' et al.'));
          return { label: r.date, text: names?.length ? `${[...new Set(names)].join(', ').replace(/, ([^,]+)$/, ' and $1')} went into Zotero. ${p.text}` : p.text };  // (the first sentence shows; the rest opens with the arrow)
        }).filter(Boolean).slice(0, 4);
        return rows.length > 0 && actBox('Earlier this week', '', rows.map(reportRow));
      })(),
    ];
  } else if (name.includes('flame')) {
    // Mother Flame (29 Nov 2026): the planner's own two weeks, and the cards Stella filed for Levin lately
    const L = labData(), f = L?.flame;
    const filed = (vault.read('System/Filed.md') || '').split('\n').filter((l) => l.startsWith('- 2')).slice(-5).reverse()
      .map((l) => { const [at, path, ...rest] = l.slice(2).split(' | '); return { label: when(at.trim()).replace(/^(\d+ \w+) \d\d:\d\d$/, '$1'), text: `${rest.join(' | ').trim()} → ${title((path || '').trim())}` }; });
    const cal = md.splitFrontmatter(vault.read(CALENDAR) || '').data.updated;
    boxes = [
      actBox('', '', fitLine([[busy && state, f && `${f.lists} lists`, f && `${f.notes} notes`, cal && `calendar ${when(String(cal))}`].filter(Boolean).join(' · ') || 'Idle'])),
      ...labBoxes('flame'),
      filed.length > 0 && actBox('Filed by Stella', '', filed.map(reportRow)),
    ];
  } else {
    // the Library: what was filed each night and how big it is; Punk Records: the notes made each night
    const ohara = name.includes('ohara');
    const re = ohara ? /^filed$/i : /^pipeline$/i;
    const nights = runs.filter((r) => r.nightly).map((r) => ({ date: r.date, part: r.parts.find((x) => re.test(x.label)) })).filter((x) => x.part)
      .map((x) => ({ ...x, part: { ...x.part, text: x.part.text.replace(DULL_LEAD, '') } })).filter((x) => x.part.text && !DULL.test(x.part.text));
    const size = ohara && last?.parts.find((x) => /^library index$/i.test(x.label));
    boxes = [
      // one grey status line at the top, as on Stella's sheet (Levin, 23 Nov 2026: "unify their designs"): what it is
      // doing now, if anything, then the newest work (Library) or the repairs waiting and the newest note (Punk Records);
      // the longest version that fits on one line
      (() => {
        const lib = md.splitFrontmatter(vault.read('System/Library.md') || '').data;
        const lastOf = (re) => row.detail?.match(re)?.[1]?.trim();
        const now = busy && state;
        const line = (...b) => b.filter(Boolean).join(' · ').replace(/^./, (c) => c.toUpperCase());
        const a = ohara ? lastOf(/last added ([^·]+)/i) : lastOf(/last note ([^·]+)/i);
        const rep = !ohara && lib.repairs != null && lib.repairs !== '' && lib.repairs;
        const variants = (ohara
          ? (now && row.detail && !a  // while it extracts: how far, and which work ("40 of 207 · Cirener et al. 2021")
            ? (() => { const m = row.detail.match(/^(.*?)\s*\((\d+ of \d+)[^)]*\)\s*$/); const work = m ? m[1] : row.detail, of = m?.[2];
                return [line(now, of, work), line(now, of), line(now)]; })()
            : [line(now, a && `last added ${a}`), line(now, a), line(now || 'Idle')])
          : [line(now, rep && `${rep} repairs waiting`, a && `last note ${a}`), line(now, rep && `${rep} repairs waiting`), line(now, rep && `${rep} repairs`), line(now || 'Idle')]).filter(Boolean);
        return actBox('', '', fitLine(variants));
      })(),
      ...labBoxes(ohara ? 'ohara' : 'punk'),  // figures and bars of the last two weeks (29 Nov 2026)
      ohara && (() => {  // the newest works in the index (the card shows how many there are)
        const seen = new Set(), rows = (vault.read('System/Library.md') || '').split('\n').map((l) => l.match(/^- (.+?) \|.*\| (\d{4}-\d\d-\d\d(?: \d\d:\d\d)?)[^|]*$/)).filter(Boolean)
          .sort((a, b) => b[2].localeCompare(a[2])).filter((m) => !seen.has(m[1]) && seen.add(m[1])).slice(0, 5);
        return rows.length > 0 && actBox('Newest', '', rows.map((m) => reportRow({ label: new Date(m[2].slice(0, 10) + 'T12:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }), text: m[1] })));
      })(),
      // what the last nights brought here, without the nights where nothing happened
      nights.length > 0 && actBox(ohara ? 'Filed' : 'Lately', '', nights.slice(0, 4).map((x) => reportRow({ label: x.date, text: x.part.text }))),
    ];
  }
  return h('div', { class: 'sheet activity-sheet', role: 'dialog', 'aria-label': row.name },
      // what it is doing, beside its name: one line for both
      h('div', { class: 'sheet-head' }, h('span', { class: 'label' }, row.name), h('button', { class: 'quiet', 'aria-label': 'Close', onclick: close }, '×')),
      boxes,
      null);
}
// a grey top line that must stay on one line: it carries the texts, longest first; fitLines() picks the longest that fits
const fitLine = (variants) => h('div', { class: 'act-row act-health act-fit', 'data-variants': JSON.stringify(variants) }, variants[0]);
function fitLines(root) {
  for (const el of root.querySelectorAll('.act-fit')) {
    if (!el.clientWidth) { el.textContent = JSON.parse(el.dataset.variants)[0]; continue; }  // (not laid out yet: nothing to measure)
    const fits = () => el.scrollWidth <= el.clientWidth + 1;
    // never cut off, a shorter wording instead (Levin, 14 Nov 2026: never longer than the box, no dots; 1 Dec 2026: "the
    // text on mobile would never be cut off ... it would just show different text"): each text as written, then each
    // without brackets and this year's number ("no backup since 30 Nov"), then the longest parts go (the first one
    // stays), and only then whole words from the end, never leaving an open bracket or a word like "since" at the end
    const variants = JSON.parse(el.dataset.variants);
    for (const v of [...variants, ...variants.map(plainLine)]) { el.textContent = v; if (fits()) break; }
    const parts = el.textContent.split(' · ');
    while (!fits() && parts.length > 1) { let k = 1; parts.forEach((x, i) => { if (i && x.length >= parts[k].length) k = i; }); parts.splice(k, 1); el.textContent = parts.join(' · '); }
    const words = el.textContent.split(' ');
    while (!fits() && words.length > 1) { words.pop(); el.textContent = tidyEnd(words.join(' ')); }
  }
}
const plainLine = (s) => s.replace(/\s*\([^)]*\)?/g, '').replaceAll(` ${new Date().getFullYear()}`, '').replace(/\s+/g, ' ').trim();
const tidyEnd = (s) => {
  const o = s.lastIndexOf('(');
  if (o >= 0 && s.indexOf(')', o) < 0) s = s.slice(0, o);
  return s.replace(/[;,:·(\s]+$/, '').replace(/(\s+(and|or|of|the|a|an|to|in|on|at|by|for|with|since|from|until|than))+$/i, '').replace(/[;,:·\s]+$/, '');
};
// a station's size, in grey under its name on the Lab: the works in the Library, the notes in Punk Records
function stationTotal(name) {
  const lib = md.splitFrontmatter(vault.read('System/Library.md') || '').data;
  // Mother Flame: the open tasks on all lists of the planner (the Planner tab's lists; not the collections, not the Dailies) (Levin,
  // 1 Dec 2026: "instead of counting the lists ... the total amount of items on all lists, excluding those in collections");
  // counted as the sidebar counts each list, so the numbers agree
  if (/flame/i.test(name)) return `${nf(plannerTasks())} tasks`;
  return /ohara/i.test(name) ? lib.works && `${nf(lib.works)} works` : lib.notes && `${nf(lib.notes)} notes`;
}

const plannerTasks = () => memoized('plannerTasks', () => vault.list().map((f) => f.path)
  .filter((p) => /\.md$/i.test(p) && section(p) === 'Lists' && ['planner', 'lists'].includes(area(p)))
  .reduce((n, p) => { const t = vault.read(p) || ''; return n + (md.fileType(p, t) === 'list' ? md.countOpen(t) : 0); }, 0));
// ---------- the Lab's cards: what got done lately (System/Lab.md, written each hour by Stella's heartbeat) ----------
// Levin, 29 Nov 2026: "Perhaps it's possible to add more visual, something more, that I can see what exactly is going
// on in the lab ... it's probably cleanest when it's in the card". Display only; the figures come from records that
// exist anyway and are refreshed by the hourly heartbeat, so they are at most an hour old.
const labData = () => memoized('labdata', () => {
  const t = vault.read(LAB) || '', m = t.match(/```json\n([\s\S]*?)\n```/);
  try { return m ? JSON.parse(m[1]) : null; } catch { return null; }
});
const nf = (n) => Number(n || 0).toLocaleString('en-GB');
const lastSum = (a, k = a?.length || 0) => (a || []).slice(-k).reduce((x, y) => x + y, 0);
// three figures side by side: a big number, a small grey word under it
const labTiles = (tiles) => h('div', { class: 'lab-tiles' }, tiles.filter(Boolean).map(([n, label]) =>
  h('div', { class: 'lab-tile' }, h('span', { class: 'lab-n' }, n), h('span', { class: 'lab-l' }, label))));
// two weeks as pixel bars (Levin, 29 Nov 2026: "more aesthetic and accessible ... more functional ... they're very
// vertically stunted"): heights in steps of whole pixels of the app's 4 px grid, past days dithered, today in orange; a
// dashed line at the top says the scale; under each bar the weekday's letter. Tap (or focus) a bar and the line above
// says that day and its count; the tallest day sets the scale (square root, so one huge day does not flatten the rest)
const LAB_STEP = 4;
function labBars(values, days, label, unit = '') {
  if (!values?.length) return null;
  const max = Math.max(...values), top = Math.sqrt(Math.max(1, max));
  const full = (d) => new Date(d + 'T12:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  const letter = (d) => new Date(d + 'T12:00').toLocaleDateString('en-GB', { weekday: 'narrow' });
  const last = values.length - 1;
  const dayEl = h('span', { class: 'lab-sel-day' }, 'today'), valEl = h('span', { class: 'lab-sel-n' }, nf(values[last]) + unit);
  const pick = (i, btn) => {
    dayEl.textContent = i === last ? 'today' : full(days[i]); valEl.textContent = nf(values[i]) + unit;
    btn?.parentElement.querySelectorAll('.lab-bar.on').forEach((b) => b.classList.remove('on'));
    btn?.classList.add('on');
  };
  const steps = (v) => (v ? Math.max(1, Math.round(Math.sqrt(v) / top * 18)) : 0);  // 18 steps of 4 px: 72 px at most
  const bars = h('div', { class: 'lab-bars', role: 'group', 'aria-label': `${label}, the last ${values.length} days` },
    values.map((v, i) => h('button', { type: 'button', class: 'lab-bar' + (i === last ? ' today on' : '') + (v ? '' : ' zero'),
      'aria-label': `${full(days[i])}: ${nf(v)}${unit}`, onclick: (e) => { e.stopPropagation(); pick(i, e.currentTarget); },
      onfocus: (e) => pick(i, e.currentTarget), onpointerenter: (e) => { if (e.pointerType === 'mouse') pick(i, e.currentTarget); } },
      h('span', { class: 'lab-bar-fill', style: `height:${steps(v) * LAB_STEP}px` }),
      h('span', { class: 'lab-bar-day', 'aria-hidden': 'true' }, letter(days[i])))));
  bars.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') pick(last, bars.children[last]); });
  return h('div', { class: 'lab-chart' },
    h('div', { class: 'lab-chart-head' }, h('span', { class: 'lab-chart-title' }, label), h('span', { class: 'lab-sel' }, dayEl, valEl)),
    h('div', { class: 'lab-plot' }, max > 0 && h('span', { class: 'lab-max', 'aria-hidden': 'true' }, nf(max)), bars));
}
// how far a long job has come: a row of pixel blocks, filled as far as it has come
const LAB_BLOCKS = 24;
const labProgress = (done, total, label, note = '') => total > 0 && (() => {
  const pct = Math.min(1, done / total), on = Math.round(pct * LAB_BLOCKS);
  return h('div', { class: 'lab-chart lab-progress' },
    h('div', { class: 'lab-chart-head' }, h('span', { class: 'lab-chart-title' }, label),
      h('span', { class: 'lab-sel' }, h('span', { class: 'lab-sel-day' }, `${nf(done)} of ${nf(total)}`), h('span', { class: 'lab-sel-n' }, `${Math.round(pct * 100)}%`))),
    h('div', { class: 'lab-blocks', role: 'progressbar', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(done) },
      Array.from({ length: LAB_BLOCKS }, (_, i) => h('span', { class: i < on ? 'on' : '' }))),
    note && h('div', { class: 'lab-note' }, note));
})();
// what runs in the background right now, a line each, with a slow pulse
// (what it does in plain words; in grey only since when; its record's name on hover; the box says the true count)
const labRunning = (jobs, n) => jobs?.length > 0 && actBox('Running now', n > jobs.length ? `${jobs.length} of ${n}` : `${n || jobs.length}`, jobs.map((j) =>
  h('div', { class: 'act-row lab-job', title: j.name }, h('i', { class: 'lab-pulse', 'aria-hidden': 'true' }),
    h('span', { class: 'act-text' }, h('span', { class: 'lab-job-name' }, j.what[0].toUpperCase() + j.what.slice(1)),
      j.since && h('span', { class: 'lab-job-what' }, ` · since ${when(j.since)}`)))));
// the dashboard part of a card: its figures and bars, under the grey status line
function labBoxes(name) {
  const L = labData();
  if (!L) return [];
  const d = L.days, lib = md.splitFrontmatter(vault.read('System/Library.md') || '').data;
  // short labels, one or two lines at most, the same three figures per card (Levin, 29 Nov 2026)
  if (name === 'stella') {
    const s = L.stella || {};
    // the same order as the other cards: the grey line, Two weeks, then what runs now (Levin, 1 Dec 2026)
    return [actBox('Two weeks', '', [
        labTiles([[nf(lastSum(s.jobs_done, 1)), 'jobs done today'], [nf(lastSum(s.moves, 7)), 'files moved this week'], [nf(s.trashed), 'to the Trash']]),
        labBars(s.moves, d, 'Files filed or moved'),
        labBars(s.jobs_done, d, 'Jobs finished')]),
      labRunning(s.running, s.running_n)];
  }
  if (/ohara/.test(name)) {
    const o = L.ohara || {}, c = o.compressed || {};
    return [actBox('Two weeks', '', [
      labTiles([[nf(lib.works), 'works'], [nf(lastSum(o.filed, 7)), 'filed this week'], [`${c.saved_gb ?? 0} GB`, 'saved by compression']]),
      labBars(o.filed, d, 'PDFs filed'),
      labBars(o.extracted, d, 'Full texts made'),
      labProgress(c.checked, c.queued, 'Compression', `${nf(c.files)} PDFs made smaller so far`)])];
  }
  if (/punk/.test(name)) {
    const p = L.punk || {};
    return [actBox('Two weeks', '', [
      labTiles([[nf(lastSum(p.merged, 1)), 'merged today'], [nf(p.paged), 'notes with pages'], [nf(p.waiting), 'repairs waiting']]),
      labBars(p.merged, d, 'Texts merged'),
      labBars((p.fixed || []).map((v, i) => v + ((p.repaired || [])[i] || 0)), d, 'Repairs applied'),
      labProgress(p.paged, Number(lib.works) || 0, 'Notes in pages', 'Divided into their PDF’s pages')]),
      p.recent?.length > 0 && actBox('Just merged', '', p.recent.map((x) => reportRow({ label: when(x.at), text: x.work })))];
  }
  if (/flame/.test(name)) {
    // (no "saves": Levin, 29 Nov 2026, "that might not be a stat worth keeping"; what is due in the next seven days
    // instead, counted here from the lists themselves)
    const f = L.flame || {}, from = iso(new Date()), to = iso(addDays(new Date(), 6));
    const due = vault.list().map((x) => x.path).filter((p) => /^Lists\/.*\.md$/i.test(p))
      .reduce((n, p) => n + md.parseList(vault.read(p) || '').filter((x) => x.kind === 'item' && !x.checked && x.due && x.due >= from && x.due <= to).length, 0);
    return [actBox('Two weeks', '', [
      labTiles([[nf(lastSum(f.ticked, 7)), 'ticked this week'], [nf(due), 'due this week'], [nf(lastSum(f.filed, 7)), 'cards filed']]),
      labBars(f.ticked, d, 'Ticked off')])];
  }
  return [];
}
const actRows = () => { const { stella: st, stations } = readActivity(); return [st || { name: 'Stella', state: '', detail: '', more: [] }, ...stations]; };
function openActivity(row, slide = null) {
  $('.sheet-back')?.remove();
  const close = () => back.remove();
  // all three the same size, with no empty space (Levin, 11 Nov 2026): as tall as the fullest of the three (never taller
  // than the ≡ menu on the phone); in the others the last box reaches down to the bottom
  const probe = h('div', { class: 'sheet-back no-fade', style: 'visibility:hidden; pointer-events:none' });
  document.body.append(probe);
  let tall = 0;
  for (const r of actRows()) { const p = actSheet(r, () => {}); probe.replaceChildren(p); fitLines(p); tall = Math.max(tall, p.getBoundingClientRect().height); }
  probe.remove();
  const back = h('div', { class: 'sheet-back', onclick: (e) => { if (e.target === back) close(); } }, actSheet(row, close));
  if (slide) back.classList.add('no-fade');
  document.body.append(back);
  // the height stays once it is open: a row opened with the arrow scrolls inside, the sheet never grows upwards
  const sh = $('.activity-sheet', back);
  fitLines(sh);
  // each as tall as what it shows (Levin, 22 Nov 2026): the Library and Punk Records sheets are one line now, and an empty
  // box the height of Stella's looked broken
  sh.style.height = tall + 'px';  // all three the same height again (Levin, 22 Nov 2026), each with something in it
  if (slide) sh.classList.add(slide > 0 ? 'slide-next' : 'slide-prev');
  // a sideways swipe goes to the next or the one before: Stella, Library of Ohara, Punk Records (Levin, 11 Nov 2026)
  let x0 = null, y0 = 0;
  sh.addEventListener('touchstart', (e) => { x0 = e.touches.length === 1 ? e.touches[0].clientX : null; y0 = e.touches[0].clientY; }, { passive: true });
  sh.addEventListener('touchend', (e) => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0; x0 = null;
    if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    const all = actRows();
    const k = all.findIndex((r) => r.name.toLowerCase() === row.name.toLowerCase()), next = all[k + (dx < 0 ? 1 : -1)];
    if (next) openActivity(next, dx < 0 ? 1 : -1);
  }, { passive: true });
}

// a sprite strip played with CSS steps; `scale` = screen pixels per sprite pixel
function sprite(name, scale, cls = '') {
  const el = h('div', { class: `sprite ${name.startsWith('stella') ? 'stella' : ''} ${cls}`, style: `--px:${scale}px` });
  const img = new Image();
  // Stella has his own dark-mode drawing (grey lines); the stations are simply inverted by CSS
  const file = name.startsWith('stella') && isDark() ? `${name}-dark` : name;
  img.onload = () => {
    const frames = SPRITES[name] || 1, fw = img.naturalWidth / frames;
    Object.assign(el.style, {
      width: `${fw * scale}px`, height: `${img.naturalHeight * scale}px`,
      backgroundImage: `url(sprites/${file}.png)`, backgroundSize: `${img.naturalWidth * scale}px auto`,
    });
    el.style.setProperty('--strip', `${-img.naturalWidth * scale}px`);
    el.style.setProperty('--frames', frames);
    el.classList.toggle('animated', frames > 1);
  };
  img.src = `sprites/${file}.png`;
  return el;
}

let stellaAt = 0; // which station Stella stood at last, so he walks from there
// Stella's hourly runs (System/Heartbeat.md, from `stella beat start` / `stella beat done "…"`): newest first;
// a start with no end before the next start never finished (usually stopped at a permission prompt)
function heartbeats() {
  const rows = (vault.read('System/Heartbeat.md') || '').split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2).split(' | '));
  const runs = [];
  for (const [at, kind, note = ''] of rows) {
    if (kind === 'start') runs.push({ start: at, end: null, note: '' });
    else if (kind === 'done') { const open = runs.at(-1); if (open && !open.end) Object.assign(open, { end: at, note }); else runs.push({ start: null, end: at, note }); }
  }
  const now = Date.now(), t = (x) => new Date(x.replace(' ', 'T')).getTime();
  return runs.reverse().map((r, i) => ({ ...r, state: r.end ? 'ok' : i === 0 && now - t(r.start) < 55 * 60e3 ? 'running' : 'stuck' }));
}
function labView() {
  const { updated, stella, stations } = readActivity();
  const small = isMobile();
  // Stella stands in the same row as the two stations (Levin, 8 Nov 2026: the free space used, less height); she types or
  // writes while she works at one, and thinks while idle
  const target = stella ? stations.findIndex((s) => s.name.toLowerCase() === stella.state.toLowerCase()) : -1;
  const work = stella && target >= 0 ? (/writ|note|draft/i.test(stella.detail) ? 'stella-write' : 'stella-type') : 'stella-think';
  const stellaCell = h('button', { class: 'station stella-cell' + (target < 0 ? ' quiet' : ''), 'aria-label': 'What Stella is doing', onclick: () => openActivity(stella || { name: 'Stella', state: '', detail: '', more: [] }) },
    h('div', { class: 'fig' }, sprite(work, small ? 3 : 4, work === 'stella-think' ? 'thinks' : '')), h('div', { class: 'label' }, 'Stella'));
  const open = (p) => (vault.exists(p) ? md.countOpen(vault.read(p)) : 0);
  // the Filer: one card per row, as in Google Tasks (tick, swipe, hold to drag, ⇢ to file, ··· for details); its Completed
  // goes to the very bottom of the page
  const inbox = vault.read(INBOX) || '', cards = md.parseList(inbox).filter((x) => x.kind === 'item');
  const last = heartbeats()[0];
  const filer = cards.length > 0 ? listView(INBOX, inbox) : null, done = filer?.querySelector(':scope > .completed') || null;
  done?.remove();
  return h('div', { class: 'page lab-page' },
    // Stella's own report time, not the app's sync (that shows at the bottom of the sidebar)
    pageHead('Lab', 'Lab'),
    h('section', { class: 'scene' },
      h('div', { class: 'stations', style: `grid-template-columns: repeat(${stations.length + 1}, 1fr)` }, stellaCell,
        stations.map((s) => h('button', { class: 'station' + (quiet(s.state) ? ' quiet' : ''), 'aria-label': `${s.name}: what it is doing`, onclick: () => openActivity(s) },
          h('div', { class: 'fig' }, sprite('station-' + stationSprite(s.name), small ? 5 : 7)),  // a bit taller beside Stella (Levin, 11 Nov 2026: version A)
          // its name and, in grey, only its size (Levin, 22 Nov 2026: "it should still say their names ... only show the total
          // amount of works/texts in each in grey, but then clicking on them should show different information")
          h('div', { class: 'label' }, s.name),
          stationTotal(s.name) && h('div', { class: 'meta' }, stationTotal(s.name)),
          )))),
    h('section', { class: 'lab-filer' },
      h('div', { class: 'day-head' }, h('span', { class: 'label', oncontextmenu: (e) => filerMenu(e) }, PAD),
        cards.filter((x) => !x.checked).length > 1 && h('a', { class: 'meta filer-sort', href: `#/sort/${encodeURIComponent(INBOX)}` }, 'Sort one by one →')),
      filer || emptyState('All done')),
    // the Lab's pages, as buttons (no Questions, Tasks or Research since 29 Nov 2026: Claude asks in Claude)
    h('nav', { class: 'lab-links' },
      // Heartbeat first: a heart while his hourly runs work, a red × when the last one stopped (Levin, 8 Nov 2026)
      [['#/heartbeat', 'Heartbeat', last && (last.state === 'stuck' ? '×' : 'heart')],
        ['#/people', 'People'],  // no Rules and no Words since 17 Dec 2026: nothing is filed by cue words any more
        ['#/recent', 'Recent'],  // here since 11 Nov 2026, out of the phone's bar
        [JOURNAL, 'Journal'],  // (Levin, 22 Dec 2026: "There could be a button that says journal")
        ...vault.list().map((f) => f.path).filter((p) => /\.md$/i.test(p) && area(p) === 'lab' && p !== DICTATION).sort(byOrder).map((p) => [p, title(p)])]
        .filter(([p]) => p.startsWith('#') ? p !== '#/people' || vault.exists(PEOPLE) : p === JOURNAL || vault.exists(p))
        .map(([p, l, n, fresh]) => h('a', { class: 'lab-link', href: p.startsWith('#') ? p : fileHref(p) }, l,
          fresh ? h('i', { class: 'nav-new', 'aria-label': `${fresh} new` }, String(fresh))
            : n === 'heart' ? h('span', { class: 'lab-heart', 'aria-label': 'working', html: pix(ICONS.heart) })
            : n ? h('span', { class: 'lab-n' + (n === '×' ? ' bad' : '') }, String(n)) : null))),
    done && h('section', { class: 'lab-done' }, done));
}

// Stella's hourly runs, newest first: ✓ finished (with what that run did), × stopped before the end, … running now
const beatsOpen = new Set();  // runs shown in full: a tap on a run opens or closes its whole note (Levin, 8 Nov 2026)
function heartbeatView() {
  // every run with its weekday and time in one short form ("Tue 02:48"), in a column of one width, so the notes all start
  // at the same place (Levin, 1 Dec 2026: "unify the horizontal spacing of the two columns ... once it says yesterday, the
  // text is indented much more"); the page holds the 40 newest runs, under two days, so the weekday says which day
  const runs = heartbeats().slice(0, 40),
    hm = (x) => x ? `${new Date(x.slice(0, 10) + 'T12:00').toLocaleDateString('en-GB', { weekday: 'short' })} ${x.slice(11, 16)}` : '';
  const toggle = (e, k) => { const on = e.currentTarget.classList.toggle('open'); if (on) beatsOpen.add(k); else beatsOpen.delete(k); e.currentTarget.setAttribute('aria-expanded', String(on)); };
  return h('div', { class: 'page heartbeat-page' },
    pageHead('Lab', 'Heartbeat', help('Stella runs once an hour. A heart: the run finished, with what it did. ×: it stopped before the end (usually waiting at a permission prompt: open Stella · Heartbeat in the Claude app). …: running now.')),
    runs.length ? h('section', { class: 'beats wk-box' }, runs.map((r, i, _, k = r.start || r.end || String(i)) => h('div', { class: 'beat beat-' + r.state + (beatsOpen.has(k) ? ' open' : ''),
      role: 'button', tabindex: '0', 'aria-expanded': String(beatsOpen.has(k)), onclick: (e) => toggle(e, k), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(e, k); } } },
      h('span', { class: 'beat-mark', 'aria-label': { ok: 'finished', stuck: 'did not finish', running: 'running' }[r.state], html: r.state === 'ok' ? pix(ICONS.heart) : { stuck: '×', running: '…' }[r.state] }),
      h('span', { class: 'beat-time' }, hm(r.start || r.end)),
      h('span', { class: 'beat-note' }, r.note || (r.state === 'stuck' ? 'did not finish' : r.state === 'running' ? 'running' : '')))))
      : emptyState('No runs yet'));
}

// what is new is marked red where it is (Levin, 8 Nov 2026), and counts as seen two seconds after it was shown
let seeTimer = null;
function seeLater(what, mark) {
  clearTimeout(seeTimer);
  const at = location.hash;
  seeTimer = setTimeout(() => { if (location.hash !== at) return; mark(); saveUi(); renderTabbar(); renderSide(); render(); }, 2000);
}
// (the Questions page and the voice answers went on 29 Nov 2026: Claude asks in a Claude chat, never in Mother Flame)

// ---------- settings ----------
// a new device: one field. Owner and repository are known; only the token is personal.
function welcomeView() {
  return h('div', { class: 'page welcome' },
    pageHead('', APP_NAME),
    h('form', { class: 'settings', onsubmit: async (e) => {
      e.preventDefault();
      const next = { ...REPO, backend: 'github', token: $('input', e.target).value.trim() };
      const msg = $('.welcome .msg');
      msg.textContent = 'Opening…';
      try {
        await makeBackend(next).check();
        settings = next; store(KEYS.settings, settings);
        await start();
        location.hash = '#/';
      } catch (err) { msg.textContent = /401|Bad credentials/.test(err.message) ? 'That token didn’t work.' : err.message; }
    } },
      h('label', { class: 'field' }, h('span', {}, 'Token'),
        h('input', { type: 'password', placeholder: 'github_pat_…', autocomplete: 'off', spellcheck: false, required: true })),
      h('div', { class: 'row' }, h('button', { class: 'primary', type: 'submit' }, 'Open'), h('span', { class: 'msg meta' }))),
    h('p', { class: 'meta welcome-help' },
      h('a', { href: 'https://github.com/settings/personal-access-tokens/new', target: '_blank', rel: 'noopener' }, 'Create a token ↗'),
      h('br'), `Repository: only ${REPO.repo}. Permission: Contents, read and write.`));
}

function settingsView(first = false) {
  if (first && !window.__folderAvailable) return welcomeView();
  const s = { ...REPO, ...settings };
  const field = (name, label, attrs = {}) => h('label', { class: 'field' }, h('span', {}, label), h('input', { name, value: s[name] || '', autocomplete: 'off', spellcheck: false, ...attrs }));
  const folderOk = !!window.__folderAvailable;
  const st = vault.status;
  return h('div', { class: 'page settings-page' },
    pageHead('Settings', first ? APP_NAME : 'Settings'),
    first && h('p', { class: 'lede' }, 'Your lists, notes and trackers, as plain Markdown in a private GitHub repository.'),
    h('form', { class: 'settings', onsubmit: async (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(e.target));
      const next = { ...settings, ...data };
      const msg = $('.settings .msg');
      msg.textContent = 'Checking…';
      try {
        const warn = await makeBackend(next).check();
        settings = next; store(KEYS.settings, settings);
        msg.textContent = warn || 'Connected.';
        await start();
        location.hash = '#/';
      } catch (err) { msg.textContent = err.message; }
    } },
      h('fieldset', {},
        h('legend', { class: 'label' }, 'Storage'),
        [['github', 'GitHub'], ['device', 'This device only'], folderOk && ['folder', 'This Mac (preview)']]
          .filter(Boolean).map(([v, l]) => h('label', { class: 'radio' }, h('input', { type: 'radio', name: 'backend', value: v, checked: (s.backend || 'github') === v, onchange: (e) => { settings.backend = e.target.value; renderMain(); } }), h('span', {}, l)))),
      (s.backend || 'github') === 'github' && h('fieldset', {},
        h('legend', { class: 'label' }, 'Repository'),
        field('owner', 'Owner', { placeholder: 'your-github-name' }),
        field('repo', 'Repository', { placeholder: 'vault' }),
        field('branch', 'Branch'),
        field('root', 'Folder inside the repository (optional)'),
        field('token', 'Access token', { type: 'password', placeholder: 'github_pat_…' }),
        help('A fine-grained GitHub token for this repository only, with Contents: read and write. It stays on this device.')),
      h('div', { class: 'row' }, h('button', { class: 'primary', type: 'submit' }, 'Save and connect'), h('span', { class: 'msg meta' }))),
    !first && h('section', { class: 'settings-status' },
      h('div', { class: 'label' }, 'Status'),
      h('p', {}, `${vault.backend?.label || '—'} · ${vault.list().length} files · ${st.state}${st.pending ? ` · ${st.pending} waiting` : ''}`),
      // which release this device runs (the service worker's cache name), to check the phone has the newest one
      (() => { const el = h('p', { class: 'meta app-version' }); caches?.keys().then((k) => { const v = k.filter((x) => /^v\d+$/.test(x)).sort((a, b) => b.slice(1) - a.slice(1))[0]; el.textContent = v ? `App ${v}` : ''; }).catch(() => {}); return el; })(),
      st.error && h('p', { class: 'meta' }, st.error),
      h('div', { class: 'row' },
        h('button', { onclick: () => vault.sync() }, 'Sync now'),
        h('button', { onclick: async () => {
          if (vault.status.pending && !confirm(`${vault.status.pending} changes have not been sent yet and will be lost. Continue?`)) return;
          await vault.reset(); location.reload();
        } }, 'Reload all files'))),
    h('section', { class: 'settings-help' },
      h('div', { class: 'label' }, 'Appearance'),
      h('div', { class: 'segmented' }, [['auto', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) =>
        h('button', { class: getPref(KEYS.theme, 'auto') === v ? 'on' : '', onclick: () => { setPref(KEYS.theme, v); applyTheme(); renderMain(); } }, l)))),
    h('section', { class: 'settings-help' },
      h('div', { class: 'label' }, 'Icon', help('Used when you add the app to the Home Screen or Dock; an icon already there stays until you remove the app and add it again.')),
      h('div', { class: 'icon-pick' }, ['light', 'dark'].map((v) => {
        const sfx = v === 'dark' ? '-dark' : '';
        const on = getPref(KEYS.icon, 'dark') === v;
        return h('button', { class: 'icon-option' + (on ? ' on' : ''), onclick: () => {
          setPref(KEYS.icon, v);
          $('#touch-icon').href = `icons/apple-touch-icon${sfx}.png`;
          $('#manifest').href = `manifest${sfx}.webmanifest`;
          renderMain();
        }, 'aria-label': v === 'dark' ? 'Dark icon' : 'Light icon' }, h('img', { src: `icons/icon-192${sfx}.png`, alt: '' }));
      }))),
    h('section', { class: 'settings-help' },
      h('div', { class: 'label' }, 'Install', help('iPhone: Safari → Share → Add to Home Screen, with Open as Web App on. Mac: Safari → File → Add to Dock.'))));
}

// ---------- boot ----------
function makeBackend(s) {
  if (s.backend === 'folder') return new FolderBackend();
  if (s.backend === 'device') return new DeviceBackend();
  if (!s.owner || !s.repo || !s.token) throw new Error('Owner, repository and token are needed.');
  return new GitHubBackend(s);
}
const backendKey = (s) => (s.backend === 'github' ? `gh:${s.owner}/${s.repo}@${s.branch}/${s.root || ''}` : s.backend);

let started = false;
async function start() {
  vault.backend = null;
  const backend = makeBackend(settings);
  navigator.storage?.persist?.().catch(() => {});  // keep the offline copy: the browser shouldn't clear it to free space
  await vault.open(backend, backendKey(settings));
  // edits the local database had lost come back by themselves; a word says so
  if (vault.restored) setTimeout(() => toast(`${vault.restored} unsent ${vault.restored === 1 ? 'edit' : 'edits'} brought back and sending`, null, 4000), 800);
  if (!started) {
    started = true;
    vault.on(scheduleRender);
    const pull = () => { if (document.visibilityState === 'visible') vault.sync(); };
    addEventListener('focus', pull);
    document.addEventListener('visibilitychange', pull);
    addEventListener('online', pull);
    setInterval(pull, 120000);
  }
  takeShared();
  let was = null;
  try { was = JSON.parse(sessionStorage.getItem('mf-swap') || 'null'); sessionStorage.removeItem('mf-swap'); } catch {}
  // the app opens on the Lab when it starts afresh (Levin, 8 Nov 2026); a reload (a new release swapped in while it was
  // open, or the browser's own reload) stays on the page it was on, so it never jumps away from what Levin is reading
  const nav = performance.getEntriesByType?.('navigation')?.[0]?.type;
  const reloaded = was?.shown || nav === 'reload' || nav === 'back_forward';
  if (!reloaded) { depth = far = 0; sessionStorage.setItem('mf-far', 0); history.replaceState({ n: 0, d: 0 }, '', !route().write && location.hash && location.hash !== '#/' ? location.pathname + '#/' : location.href); }
  followTab();
  render();
  if (was?.shown && was.hash === location.hash) setTimeout(() => scrollTo(0, was.y), 0);  // back where you were before the swap
  writeFromLink();
  vault.sync();
}

// a link or text shared to the app (planner.levinguever.com/?text=…) becomes a card on the Filer
function takeShared() {
  const q = new URLSearchParams(location.search);
  const text = [q.get('title'), q.get('text'), q.get('url')].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  if (!text) return;
  history.replaceState(null, '', location.pathname + '#/');
  update(INBOX, (t) => md.addItem(t, text, { top: true }));
}

async function boot() {
  document.title = APP_NAME;
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  window.__folderAvailable = local && await fetch('/api/list', { method: 'HEAD' }).then((r) => r.ok).catch(() => false);
  if (!settings.backend && window.__folderAvailable) settings = { backend: 'folder' };
  if (settings.backend) {
    try { await start(); return; } catch (e) { console.error(e); }
  }
  try { sessionStorage.removeItem('mf-swap'); } catch {}
  render();
}

// instant and current: the service worker serves the app from its copy at once, then checks for a new release (on
// opening and whenever the app comes to the front). A new release swaps in while you use the app, at a quiet moment:
// nothing being typed, no sheet open, no drag or recording, two seconds without a touch. The page and scroll position
// stay where they were. (Your lists and notes don't wait for this: they sync on their own.)
if ('serviceWorker' in navigator && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
  const had = !!navigator.serviceWorker.controller;
  let swapPending = false, touched = Date.now();
  for (const ev of ['pointerdown', 'keydown', 'scroll', 'touchmove']) addEventListener(ev, () => { touched = Date.now(); }, { passive: true, capture: true });
  const quiet = () => !editingInMain() && !document.activeElement?.matches?.('input, textarea, [contenteditable="true"]') && !$('.sheet-back')
    && !document.body.classList.contains('drawer-open') && !drag && !live && !ui.selecting?.[route().path];
  const swap = () => {
    try { sessionStorage.setItem('mf-swap', JSON.stringify({ hash: location.hash, y: scrollY, shown: document.visibilityState === 'visible' })); } catch {}
    location.reload();
  };
  const trySwap = () => {
    if (!swapPending) return;
    // (never while a picture is in memory only: it is sent or stored first; text edits are safe in the second record)
    if (vault.safeToReload() && !waiting() && (document.visibilityState === 'hidden' || (quiet() && Date.now() - touched > 2000))) swap();
    else setTimeout(trySwap, 1000);
  };
  navigator.serviceWorker.register('sw.js').then((reg) => {
    reg.update().catch(() => {});
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
    addEventListener('focus', () => reg.update().catch(() => {}));  // the Mac's Dock app: coming back to its window
    setInterval(() => reg.update().catch(() => {}), 5 * 60 * 1000);
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had) { swapPending = true; trySwap(); } });
  document.addEventListener('visibilitychange', () => { if (swapPending && document.visibilityState === 'hidden' && vault.safeToReload() && !waiting()) swap(); });
}
boot();
