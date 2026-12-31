import { marked } from '../vendor/marked.esm.js?v=1798680377';
import DOMPurify from '../vendor/purify.es.mjs?v=1798680377';

marked.setOptions({ gfm: true, breaks: true });

export const AUDIO = /\.(m4a|mp4|aac|mp3|wav|webm|ogg)$/i;
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function resolveLink(vault, target, exts = ['.md']) {
  const name = target.split('|')[0].split('#')[0].trim();
  if (!name) return null;
  const files = vault.list().map((f) => f.path);
  const lower = name.toLowerCase();
  for (const p of files) {
    const low = p.toLowerCase();
    if (low === lower || exts.some((e) => low === lower + e)) return p;
  }
  for (const p of files) {
    const base = p.split('/').pop().toLowerCase();
    if (base === lower || exts.some((e) => base === lower + e)) return p;
  }
  return null;
}

const norm = (s) => s.replace(/\[\[|\]\]/g, '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const slug = (s) => 'h-' + norm(s).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');

export function renderMarkdown(vault, text, whole = text) {
  let inFence = false;
  const named = new Map();
  for (const line of whole.split('\n')) {
    const m = line.match(/^#{1,6}\s+(.*)$/);
    if (m) for (const [, t] of m[1].matchAll(/\[\[([^\]|#]+)\]\]/g)) named.set(norm(t), slug(m[1]));
  }
  const src = text.split('\n').map((line) => {
    if (/^\s*```/.test(line)) { inFence = !inFence; return line; }
    if (inFence) return line;
    const heading = /^#{1,6}\s/.test(line);
    return line
      .replace(/!\[\[([^\]]+)\]\]/g, (_, t) => {
        const p = resolveLink(vault, t, []) || t.split('|')[0];
        const mdx = esc(_).replace(/\[/g, '&#91;').replace(/\]/g, '&#93;');
        return AUDIO.test(p) ? `<audio controls preload="none" data-vault-src="${esc(p)}" data-md="${mdx}"></audio>` : `<img data-vault-src="${esc(p)}" alt="" data-md="${mdx}">`;
      })
      .replace(/!\[([^\]]*)\]\((?!https?:)([^)]+)\)/g, (raw, alt, t) => `<img data-vault-src="${esc(decodeURI(t))}" alt="${esc(alt)}" data-md="${esc(raw).replace(/\[/g, '&#91;').replace(/\]/g, '&#93;').replace(/_/g, '&#95;').replace(/\*/g, '&#42;')}">`)
      .replace(/\[\[([^\]]+)\]\]/g, (raw, t) => {
        const [target, alias] = t.split('|');
        const md = `data-md="${esc(raw)}" data-label="${esc((alias || (target.startsWith('#') ? target.slice(1) : target)).trim())}"`;
        if (target.startsWith('#')) return `<a class="anchor" href="#~${slug(target.slice(1))}" ${md}>${esc((alias || target.slice(1)).trim())}</a>`;
        const p = resolveLink(vault, t);
        if (p) return `<a class="wikilink" href="#/f/${encodeURIComponent(p)}" ${md}>${esc((alias || target).trim())}</a>`;
        const to = !heading && named.get(norm(target));
        return to ? `<a class="anchor" href="#~${to}" data-md="${esc(raw)}" data-label="${esc(raw)}">${esc(raw)}</a>` : esc(raw);
      });
  }).join('\n');
  const html = tagLinks(DOMPurify.sanitize(marked.parse(src), { ADD_TAGS: ['audio'], ADD_ATTR: ['data-vault-src', 'target', 'controls', 'preload'] }));
  const box = document.createElement('div');
  box.innerHTML = html;
  for (const hd of box.querySelectorAll('h1, h2, h3, h4, h5, h6')) hd.id = slug(hd.textContent);
  const own = (li) => [...li.childNodes].filter((c) => !(c.nodeType === 1 && /^(UL|OL)$/.test(c.tagName))).map((c) => c.textContent).join('').trim();
  for (const ul of box.querySelectorAll('ul')) {
    const items = [...ul.children].filter((c) => c.tagName === 'LI');
    if (items.length && items.every((li) => /^#?[A-Z]?\d+\**[.:,](\s|$)/.test(own(li)))) ul.classList.add('numbered');
  }
  for (const ul of box.querySelectorAll('ul.numbered > li > ul:not(.numbered)')) ul.classList.add('lettered');
  for (const li of box.querySelectorAll('li')) {
    const host = li.firstElementChild?.tagName === 'P' ? li.firstElementChild : li;
    const kids = [...host.childNodes], br = kids.findIndex((n) => n.nodeName === 'BR');
    if (br < 0) continue;
    const rest = kids.slice(br + 1), stop = rest.findIndex((n) => /^(UL|OL)$/.test(n.nodeName));
    const note = (stop < 0 ? rest : rest.slice(0, stop)).filter((n) => n.nodeType === 1 || n.textContent.trim());
    if (!note.length) continue;
    const span = document.createElement('span'); span.className = 'li-note';
    kids[br].after(span); for (const n of note) span.append(n);
  }
  return box.innerHTML;
}

document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[href^="#~"]');
  if (!a) return;
  e.preventDefault();
  document.getElementById(a.getAttribute('href').slice(2))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

export async function hydrateImages(vault, root) {
  for (const au of root.querySelectorAll('audio[data-vault-src]:not([src])')) {
    const url = await vault.assetURL(au.dataset.vaultSrc);
    if (url) au.src = url;
  }
  for (const img of root.querySelectorAll('img[data-vault-src]')) {
    const url = await vault.assetURL(img.dataset.vaultSrc);
    if (url) { if (img.src !== url) img.src = url; } else { const gone = Object.assign(document.createElement('span'), { className: 'missing', textContent: `[${img.dataset.vaultSrc}]` }); if (img.dataset.md) gone.dataset.md = img.dataset.md; img.replaceWith(gone); }
  }
  for (const a of root.querySelectorAll('a[href^="http"]')) { a.target = '_blank'; a.rel = 'noopener'; }
}

export const TAG = /(^|[\s(])#(\p{L}{2}[\p{L}\p{N}_-]*)/gu;
function tagLinks(html) {
  if (!html.includes('#')) return html;
  const t = document.createElement('template');
  t.innerHTML = html;
  const walk = document.createTreeWalker(t.content, NodeFilter.SHOW_TEXT), nodes = [];
  while (walk.nextNode()) if (!walk.currentNode.parentElement?.closest('a, code, pre')) nodes.push(walk.currentNode);
  for (const n of nodes) {
    if (!n.data.includes('#')) continue;
    const box = document.createElement('span');
    box.innerHTML = esc(n.data).replace(TAG, (_, pre, tag) => `${pre}<a class="tag" href="#/tag/${encodeURIComponent(tag.toLowerCase())}">#${tag}</a>`);
    n.replaceWith(...box.childNodes);
  }
  return t.innerHTML;
}

const DULL = /^(?:[a-z]{2}(?:[-_][a-z]{2})?|index|default|home|main|master|start|web|www|wiki|watch|status|comments?|items?|itm|posts?|articles?|artikel|news|story|stories|pages?|show|view|details?|products?|produkte?|listing|gallery|search|results?|suche|questions|user|profile|videos?|shorts|reels?|embed|live|photos?|permalink|share|blob|tree|raw|edit|preview|files?|download|abs|pdf|html|full|fulltext|abstract|doi|amp|readme|komplettansicht|@-?\d.*|.*=.*)$/i;
const ENDING = /\.(?:[sx]?html?|php\d?|aspx?|jsp|cfm|pdf|docx?|pptx?|xlsx?|epub|txt|md|jpe?g|png|gif|webp|svg|mp[34]|mov|zip)$/i;
const ASIDE = /^(?:$|utm_|(?:fbclid|gclid|igshi?d?|si|ref|ref_\w+|ref_?src|wprov|hl|lang|locale|source|src|feature|share\w*|cmp\w*|srsltid)(?:=|$)|s=\d\d?$|[at]=[\w-]{15,}$)/i;
const WORD = /(?<![\p{L}\p{N}])(?:\p{Ll}*(?:\p{Lu}\p{Ll}{2,})+|\p{Ll}{3,}|\p{Lu}{3,}|[\p{Lo}\p{Lm}\p{M}]{2,})(?![\p{L}\p{N}])/u;
const plainly = (s) => s.replace(/(?:%[0-9a-f]{2})+/gi, (x) => { try { return decodeURIComponent(x); } catch { return x; } }).normalize('NFC').replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ');
const idLike = (w) => { const x = w.replace(/[^\p{L}\p{N}]/gu, ''); return /\d{5}/.test(w) ? !/^\d+000$/.test(x) : /\d/.test(x) && (/^[\da-f]{6,}$/i.test(x) && /[a-f]/i.test(x) || (x.match(/\d(?=\p{L})|\p{L}(?=\d)/gu) || []).length > 2 && !/^\d+(x\d+)+\p{L}{0,2}$/iu.test(x)); };
const cutAt = (t, max) => { const c = [...t]; return c.length > max + 4 ? c.slice(0, max).join('').replace(/\s+\S{0,20}$/, '').replace(/[\s,;:–-]+$/, '') + '…' : t; };
function wordsOf(part) {
  const w = plainly(part.replace(/\+/g, ' ')).replace(/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/gi, ' 00001 ').replace(/[-_\s]+|(?<!\d)\.|\.(?!\d)/g, ' ').trim().split(/ +/), all = w.length;
  while (w.length && (idLike(w[0]) || (w[1] && idLike(w[1]) && !WORD.test(w[0])))) w.shift();
  while (w.length && (idLike(w.at(-1)) || (w.length < all && /^(?:\p{L}|id|nr|art|ld)$/iu.test(w.at(-1))) || (w.length > 1 && idLike(w.at(-2)) && !WORD.test(w.at(-1))))) w.pop();
  const text = w.filter((x) => x !== '00001').join(' '); return { text: WORD.test(text) ? text : '', cut: w.length < all, long: (text.match(/\p{L}/gu) || []).length > 15 };
}
export function addressLabel(url) {
  const [, host = '', path = '', query = '', hash = ''] = url.match(/^(?:https?:\/\/)?(?:[^/\\?#]*@)?([^/\\?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/is) || [];
  const site = host.toLowerCase().replace(/^(?:www|m|mobile|old)\.(?=[^.]+\.[^.])/, ''), asks = query.slice(1).split('&').filter((q) => !ASIDE.test(q)), parts = path.split(/[/\\]/).reverse();
  if (site && !parts.some(Boolean) && !asks.length && !/[^#!/]/.test(hash)) return site;
  let lost = asks.length > 0, title = '';
  if (!/(?:^|\/)10\.\d{4,9}\//.test(path)) for (let i = 0; i < parts.length; i++) {
    const part = parts[i].replace(/;.*/, '').replace(ENDING, ''); if (!part || DULL.test(part)) continue;
    const w = wordsOf(part), name = /^(?:status|posts?|videos?|reels?|p|photos?|albums?)$/i.test(parts[i - 1]);
    if (w.text && (!(lost || w.cut) || (w.long && !(lost && name)))) { title = w.text; break; }
    lost = true;
  }
  if (!title) { const q = asks.map((x) => x.match(/^(?:q|query|search|search_query|k|title)=(.+)/i)?.[1]).find(Boolean); if (q && !/:\/\/|%3a%2f/i.test(q)) title = wordsOf(q).text; }
  if (title && site) return `${site}: ${cutAt(title, 60)}`;
  const c = [...plainly(url.replace(/^https?:\/\//i, '').replace(/^[^/\\?#]*@/, '').replace(/^www\./i, '').replace(query, () => (asks.length ? '?' + asks.join('&') : '')).replace(/\/$/, ''))];
  const front = Math.min(254, Math.max(33, [...host.replace(/^www\./i, '')].length + 1));
  return (c.length > front + 19 ? [...c.slice(0, front), '…', ...c.slice(-14)] : c).join('') || url;
}
function shortAddresses(html) {
  if (!/href="http/i.test(html)) return html;
  const t = document.createElement('template'), href = (s) => { try { return encodeURI(s).replace(/%25/g, '%'); } catch { return s; } };
  t.innerHTML = html;
  for (const a of t.content.querySelectorAll('a[href^="http" i]:not(svg a)')) {
    const url = a.textContent, to = a.getAttribute('href'); if (to !== href(url) && to !== href('http://' + url)) continue;
    a.textContent = addressLabel(url); a.title = url; a.className = 'short-link';
  }
  return t.innerHTML;
}

export function renderInline(vault, text, whole = false) {
  const html = marked.parseInline(text.replace(/!\[\[([^\]]+)\]\]/g, (_, t) => {
    const p = resolveLink(vault, t, []) || t.split('|')[0];
    return `<img class="thumb" data-vault-src="${esc(p)}" alt="">`;
  }).replace(/\[\[([^\]]+)\]\]/g, (_, t) => {
    const label = (t.split('|')[1] || t.split('|')[0]).trim();
    const p = resolveLink(vault, t);
    return p ? `<a class="wikilink" href="#/f/${encodeURIComponent(p)}">${esc(label)}</a>` : esc(label);
  }));
  const safe = DOMPurify.sanitize(html, { ADD_ATTR: ['data-vault-src', 'target'] });
  return tagLinks(whole ? safe : shortAddresses(safe));
}

export function noteBlocks(text) {
  const blocks = marked.lexer(text).map((t) => ({ type: t.type, raw: t.raw }));
  return blocks.map((b) => b.raw).join('') === text ? blocks : null;
}

export function blockToMarkdown(root) {
  const inline = (n) => {
    if (n.nodeType === 3) return n.data.replace(/\u00a0(?= |$)|(?<= )\u00a0/g, ' ').replace(/<(?=[a-z/!?])/gi, '\\<');
    if (n.nodeType !== 1) return '';
    const kids = () => [...n.childNodes].map(inline).join('');
    const tag = n.tagName.toLowerCase();
    if (n.dataset.md && (!n.dataset.label || n.textContent === n.dataset.label)) return n.dataset.md;
    if (tag === 'br') return '\n';
    if (tag === 'input') return '';
    if (tag === 'strong' || tag === 'b') return wrap(kids(), '**');
    if (tag === 'em' || tag === 'i') return wrap(kids(), '*');
    if (tag === 'del' || tag === 's') return wrap(kids(), '~~');
    if (tag === 'code') return '`' + n.textContent + '`';
    if (tag === 'img') return `![${n.alt || ''}](${n.getAttribute('src') || ''})`;
    if (tag === 'a' && n.classList.contains('tag')) return n.textContent;
    if (tag === 'a') { const href = n.getAttribute('href') || '', t = kids(); return !href || t === href ? (href || t) : `[${t}](${href})`; }
    if (tag === 'div' || tag === 'p') return kids() + '\n';
    return kids();
  };
  const wrap = (t, m) => { const x = t.match(/^(\s*)(.*?)(\s*)$/s); return x[2] ? `${x[1]}${m}${x[2]}${m}${x[3]}` : t; };
  const line = (n) => inline(n).replace(/\n+$/, '');
  const para = (n) => line(n).replace(/^([*+>#-]|\d+\.)(?=\s)/, '\\$1');
  const list = (el, depth) => [...el.children].filter((li) => li.tagName === 'LI').map((li, i) => {
    const box = li.querySelector(':scope > input[type=checkbox], :scope > p > input[type=checkbox]');
    const own = [...li.childNodes].filter((c) => !(c.nodeType === 1 && /^(UL|OL)$/.test(c.tagName)));
    let text = own.map(inline).join('').trim().replace(/[ \t]*\n\s*/g, '\n' + '\t'.repeat(depth + 1));
    if (box?.dataset.done !== undefined) text = text.replace(/^.*/, (l) => l.replace(/[ \u00a0]*✅ \d{4}-\d\d-\d\d/g, '').trimEnd() + (box.checked && box.dataset.done ? ` ✅ ${box.dataset.done}` : ''));
    const safe = text.replace(/^(\d+)(\**)\./, (_, n, st) => n + st.replace(/\*/g, '\\*') + '\\.');
    const mark = el.tagName === 'OL' ? `${(+el.getAttribute('start') || 1) + i}.` : '-';
    const sub = [...li.children].filter((c) => /^(UL|OL)$/.test(c.tagName)).map((c) => list(c, depth + 1));
    return ['\t'.repeat(depth) + mark + ' ' + (box ? (box.checked ? '[x] ' : '[ ] ') : '') + safe, ...sub].join('\n');
  }).join(el.querySelector(':scope > li > p') ? '\n\n' : '\n');
  const block = (n) => {
    if (n.nodeType === 3) return n.data.trim() ? n.data : '';
    if (n.nodeType !== 1) return '';
    const tag = n.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) return '#'.repeat(+tag[1]) + ' ' + line(n).replace(/\n/g, ' ');
    if (tag === 'ul' || tag === 'ol') return list(n, 0);
    if (tag === 'blockquote') return blocksOf(n).split('\n').map((l) => '> ' + l).join('\n');
    if (tag === 'pre') return '```\n' + n.textContent.replace(/\n$/, '') + '\n```';
    if (tag === 'hr') return '---';
    if (tag === 'div' && [...n.children].some((c) => /^(H[1-6]|UL|OL|P|DIV|BLOCKQUOTE|PRE)$/.test(c.tagName))) return blocksOf(n);
    return para(n);
  };
  const blocksOf = (el) => {
    const out = []; let run = '';
    for (const c of el.childNodes) {
      const isBlock = c.nodeType === 1 && /^(H[1-6]|UL|OL|P|DIV|BLOCKQUOTE|PRE|HR|TABLE)$/.test(c.tagName);
      if (!isBlock) { run += inline(c); continue; }
      if (run.trim()) out.push(run.replace(/\n+$/, '')); run = '';
      const b = block(c); if (b.trim()) out.push(b);
    }
    if (run.trim()) out.push(run.replace(/\n+$/, ''));
    return out.join('\n\n');
  };
  return blocksOf(root);
}
