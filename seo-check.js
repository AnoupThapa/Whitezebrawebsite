/**
 * seo-check.js  (npm run seo:check)
 * Audits the built site (the HTML files in this repo) and exits with code 1 on errors.
 *   ERROR = fix before shipping.  WARN = worth a look.
 */
const fs = require('fs');
const path = require('path');

const BASE = 'https://whitezebraconsulting.com';
const ROOT = __dirname;
const PUBLIC_PAGES = ['index.html', ...fs.readdirSync(path.join(ROOT, 'src')).filter(f => f.endsWith('.html')).map(f => `src/${f}`)];

const errors = [];
const warns = [];
const err = (f, m) => errors.push(`${f}: ${m}`);
const warn = (f, m) => warns.push(`${f}: ${m}`);

const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const stripTags = h => h.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');
const attr = (tag, name) => (tag.match(new RegExp(`${name}="([^"]*)"`)) || [])[1];

const titles = new Map();
const descriptions = new Map();
const idsByPage = {};
const pageHtml = {};

for (const f of PUBLIC_PAGES) {
    pageHtml[f] = read(f);
    idsByPage[f] = new Set([...pageHtml[f].matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
}

const expectedUrl = f => f === 'index.html' ? `${BASE}/` : `${BASE}/${f}`;

for (const f of PUBLIC_PAGES) {
    const h = pageHtml[f];
    const text = stripTags(h);

    // --- head basics
    if (!/<html lang="en"/.test(h)) err(f, 'missing <html lang="en">');
    if (!/<meta name="viewport"/.test(h)) err(f, 'missing viewport meta');
    const title = (h.match(/<title>([^<]*)<\/title>/) || [])[1];
    if (!title) err(f, 'missing <title>');
    else {
        if (title.length > 65) warn(f, `title is ${title.length} chars (aim for 60 or fewer)`);
        if (title.length < 20) warn(f, `title is short (${title.length} chars)`);
        if (titles.has(title)) err(f, `duplicate title with ${titles.get(title)}`);
        titles.set(title, f);
    }
    const desc = (h.match(/<meta name="description" content="([^"]*)"/) || [])[1];
    if (!desc) err(f, 'missing meta description');
    else {
        if (desc.length > 165) warn(f, `meta description is ${desc.length} chars (aim for 160 or fewer)`);
        if (desc.length < 70) warn(f, `meta description is short (${desc.length} chars)`);
        if (descriptions.has(desc)) err(f, `duplicate meta description with ${descriptions.get(desc)}`);
        descriptions.set(desc, f);
    }
    const canon = (h.match(/<link rel="canonical" href="([^"]*)"/) || [])[1];
    if (!canon) err(f, 'missing canonical');
    else if (canon !== expectedUrl(f)) err(f, `canonical ${canon} does not match expected ${expectedUrl(f)}`);
    const ogUrl = (h.match(/<meta property="og:url" content="([^"]*)"/) || [])[1];
    if (ogUrl !== canon) err(f, `og:url (${ogUrl}) differs from canonical (${canon})`);
    for (const p of ['og:title', 'og:description', 'og:image']) if (!h.includes(`property="${p}"`)) err(f, `missing ${p}`);
    if (!h.includes('name="twitter:card"')) err(f, 'missing twitter:card');
    if (/name="robots" content="[^"]*noindex/.test(h)) err(f, 'page is noindex but is in the public set');

    // --- headings
    const h1s = (h.match(/<h1[\s>]/g) || []).length;
    if (h1s !== 1) err(f, `expected exactly one <h1>, found ${h1s}`);
    const levels = [...h.matchAll(/<h([1-6])[\s>]/g)].map(m => Number(m[1]));
    for (let i = 1; i < levels.length; i++) if (levels[i] - levels[i - 1] > 1) { warn(f, `heading level jumps from h${levels[i - 1]} to h${levels[i]}`); break; }

    // --- images
    for (const m of h.matchAll(/<img\b[^>]*>/g)) {
        if (!/\salt="/.test(m[0])) err(f, `image without alt: ${m[0].slice(0, 80)}`);
        if (!/\swidth="/.test(m[0]) || !/\sheight="/.test(m[0])) warn(f, `image without width/height (layout shift): ${(attr(m[0], 'src') || '').slice(0, 60)}`);
        const src = attr(m[0], 'src');
        if (src && !/^(https?:|data:)/.test(src)) {
            const resolved = path.normalize(path.join(path.dirname(f), src.split('?')[0]));
            if (!fs.existsSync(path.join(ROOT, resolved))) err(f, `image file missing: ${src}`);
        }
    }
    for (const m of h.matchAll(/srcset="([^"]+)"/g)) {
        for (const part of m[1].split(',')) {
            const url = part.trim().split(/\s+/)[0];
            if (!url || /^(https?:|data:)/.test(url)) continue;
            const resolved = path.normalize(path.join(path.dirname(f), url));
            if (!fs.existsSync(path.join(ROOT, resolved))) err(f, `srcset file missing: ${url}`);
        }
    }

    // --- structured data
    const blocks = [...h.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    if (!blocks.length) err(f, 'no JSON-LD structured data');
    for (const b of blocks) {
        let json;
        try { json = JSON.parse(b[1]); } catch (e) { err(f, `invalid JSON-LD: ${e.message}`); continue; }
        const nodes = json['@graph'] || [json];
        for (const n of nodes) {
            if (n['@type'] === 'FAQPage') {
                for (const q of n.mainEntity || []) {
                    const question = q.name, answer = q.acceptedAnswer && q.acceptedAnswer.text;
                    if (!text.includes(question)) err(f, `FAQ schema question not visible on page: "${question.slice(0, 60)}"`);
                    if (!text.includes(answer)) err(f, `FAQ schema answer not visible on page for: "${question.slice(0, 60)}"`);
                }
            }
        }
        if (!nodes.some(n => [].concat(n['@type']).includes('Organization'))) warn(f, 'JSON-LD has no Organization node');
    }

    // --- internal links
    for (const m of h.matchAll(/<a\b[^>]*\shref="([^"]+)"/g)) {
        const href = m[1];
        if (/^(mailto:|tel:|javascript:|#$)/.test(href)) continue;
        if (/^https?:\/\//.test(href)) {
            if (href.startsWith(BASE)) warn(f, `absolute internal link (use relative): ${href}`);
            continue;
        }
        const [file, hash] = href.split('#');
        const target = file ? path.normalize(path.join(path.dirname(f), file)) : f;
        if (!fs.existsSync(path.join(ROOT, target))) { err(f, `broken internal link: ${href}`); continue; }
        if (hash && target.endsWith('.html')) {
            const ids = idsByPage[target] || (idsByPage[target] = new Set([...read(target).matchAll(/\sid="([^"]+)"/g)].map(x => x[1])));
            if (!ids.has(hash)) err(f, `link to missing anchor: ${href}`);
        }
    }
    const internalOut = new Set([...h.matchAll(/<a\b[^>]*\shref="([^"#]+)/g)].map(m => m[1]).filter(x => !/^(https?:|mailto:|tel:)/.test(x)));
    if (internalOut.size < 3) warn(f, 'fewer than 3 distinct internal links');
}

// --- inbound internal links (orphan pages)
const inbound = {};
for (const f of PUBLIC_PAGES) {
    for (const m of pageHtml[f].matchAll(/<a\b[^>]*\shref="([^"#]+)/g)) {
        if (/^(https?:|mailto:|tel:)/.test(m[1])) continue;
        const t = path.normalize(path.join(path.dirname(f), m[1]));
        if (t !== f) inbound[t] = (inbound[t] || 0) + 1;
    }
}
for (const f of PUBLIC_PAGES) if (f !== 'index.html' && !inbound[f]) err(f, 'orphan page: no other page links to it');
for (const f of PUBLIC_PAGES) if (f.startsWith('src/') && inbound[f] === 1) warn(f, 'only one internal link points to this page');

// --- sitemap / robots / feed / llms
const sitemap = read('sitemap.xml');
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
for (const u of locs) {
    const rel = u === `${BASE}/` ? 'index.html' : u.replace(`${BASE}/`, '');
    if (!fs.existsSync(path.join(ROOT, rel))) err('sitemap.xml', `URL has no file: ${u}`);
}
for (const f of PUBLIC_PAGES) if (!locs.includes(expectedUrl(f))) err('sitemap.xml', `missing from sitemap: ${expectedUrl(f)}`);
if (new Set(locs).size !== locs.length) err('sitemap.xml', 'duplicate URLs');
const robots = read('robots.txt');
if (!/Sitemap: https:\/\/whitezebraconsulting\.com\/sitemap\.xml/.test(robots)) err('robots.txt', 'missing Sitemap line');
if (/Disallow:\s*\/src\/js/.test(robots)) err('robots.txt', 'blocks /src/js/ (pages cannot render)');
for (const f of ['llms.txt', 'feed.xml']) if (!fs.existsSync(path.join(ROOT, f))) err(f, 'file missing (run npm run build)');
if (fs.existsSync(path.join(ROOT, 'feed.xml'))) {
    const feed = read('feed.xml');
    const items = (feed.match(/<item>/g) || []).length;
    const posts = PUBLIC_PAGES.filter(f => f.startsWith('src/') && /"@type":\s*"BlogPosting"/.test(pageHtml[f])).length;
    if (items !== posts) err('feed.xml', `has ${items} items but ${posts} posts are published`);
}

// --- report
console.log(`Checked ${PUBLIC_PAGES.length} pages.`);
if (warns.length) console.log(`\nWARN (${warns.length})\n  ` + warns.join('\n  '));
if (errors.length) console.log(`\nERROR (${errors.length})\n  ` + errors.join('\n  '));
if (!errors.length) console.log('\nNo errors.');
process.exit(errors.length ? 1 : 0);
