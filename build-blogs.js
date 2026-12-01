/**
 * Whitezebra site generator
 *
 * Reads src/blogs/*.json and generates:
 *   - src/<slug>.html            one static page per post (SEO / AEO / GEO optimised)
 *   - src/blogs/blog-index.json  list consumed by src/js/blog-engine.js
 *   - src/blog.html              static post cards + CollectionPage JSON-LD (between markers)
 *   - sitemap.xml                honest <lastmod> values, no ignored changefreq/priority
 *   - llms.txt                   plain-text site map for AI assistants
 *
 * Post JSON fields (see src/blogs/template.json):
 *   required : title, slug, category, excerpt, author, date, readTime, content{introduction,sections[],conclusion}
 *   optional : image, tags[], updated (YYYY-MM-DD), keyTakeaways[], faq[{q,a}], seo{metaTitle,metaDescription,keywords[]}
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const BLOG_FOLDER = './src/blogs';
const OUTPUT_FOLDER = './src';
const BASE_URL = 'https://whitezebraconsulting.com';
const SITE_NAME = 'Whitezebra Consulting';
const GA_ID = 'G-YHBBRVH6XS';
const FONT_CSS = 'https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,400..900;1,400..900&family=Plus+Jakarta+Sans:wght@300;400;500;600;700&display=swap';

// Posts dated after TODAY are scheduled: they are skipped until their date arrives.
// Override for testing: PUBLISH_DATE=2027-01-12 npm run build
const TODAY = process.env.PUBLISH_DATE || new Date().toISOString().split('T')[0];
let SCHEDULED = [];

const SERVICE_NAMES = {
    'digital-marketing': 'Digital Marketing',
    'ecommerce': 'E-Commerce Management',
    'graphic-design': 'Graphic Design',
    'web-management': 'Website Management',
    'accounting': 'Accounting Support',
    'admin-support': 'Admin Support',
};

const ORG_ID = `${BASE_URL}/#organization`;
const SITE_ID = `${BASE_URL}/#website`;

// Static pages: [file relative to repo root, public URL path, fallback lastmod]
const STATIC_PAGES = [
    ['index.html', '/', '2026-12-01'],
    ['src/about.html', '/src/about.html', '2026-12-01'],
    ['src/services.html', '/src/services.html', '2026-12-01'],
    ['src/ourteam.html', '/src/ourteam.html', '2026-12-01'],
    ['src/blog.html', '/src/blog.html', '2026-12-01'],
    ['src/contact.html', '/src/contact.html', '2026-12-01'],
];

// ---------- helpers ----------

function esc(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/** JSON-LD safe serialisation (never lets "</script>" terminate the block). */
function ld(obj) {
    return JSON.stringify(obj, null, 2).replace(/</g, '\\u003c');
}

function slugify(text) {
    return text.toLowerCase().replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '');
}

/** Brand name is always written "Whitezebra" (one word) so humans, crawlers and LLMs see a single entity. */
function normalizeBrand(text) {
    return (text || '').replace(/White\s*Zebra/gi, 'Whitezebra');
}

function highlightBrand(text) {
    if (!text) return '';
    return esc(normalizeBrand(text)).replace(/Whitezebra/g, '<span class="brand-color">Whitezebra</span>');
}

function isoDate(d) {
    return new Date(d).toISOString().split('T')[0];
}

function prettyDate(d, short) {
    return new Date(d).toLocaleDateString('en-US', short
        ? { month: 'short', day: 'numeric', year: 'numeric' }
        : { year: 'numeric', month: 'long', day: 'numeric' });
}

/** Inline formatting: escape, highlight the brand, and turn **bold** into <strong>. */
function inline(text) {
    return highlightBrand(text)
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>');
}

/**
 * Turn section text into HTML.
 * Authored format (preferred): blocks separated by a blank line.
 *   "- item" lines  -> <ul>,  "1. item" lines -> <ol>,  "### Title" -> <h3>,  anything else -> <p>
 *   **bold** is supported inline.
 * Legacy format (one long string, no blank lines): split into 3-sentence paragraphs.
 */
function toParagraphs(text, perParagraph = 3) {
    text = text || '';
    const authored = /\n\n|^\s*(- |\d+\. |### )/m.test(text);
    if (!authored) {
        const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z0-9'"(])/);
        const out = [];
        for (let i = 0; i < sentences.length; i += perParagraph) out.push(sentences.slice(i, i + perParagraph).join(' '));
        return out.filter(Boolean).map(p => `<p>${inline(p)}</p>`).join('\n');
    }
    return text.split(/\n{2,}/).map(b => b.trim()).filter(Boolean).map(block => {
        const lines = block.split('\n').map(l => l.trim());
        if (lines.every(l => /^- /.test(l))) return `<ul>${lines.map(l => `<li>${inline(l.slice(2))}</li>`).join('')}</ul>`;
        if (lines.every(l => /^\d+\.\s/.test(l))) return `<ol>${lines.map(l => `<li>${inline(l.replace(/^\d+\.\s/, ''))}</li>`).join('')}</ol>`;
        if (lines[0].startsWith('### ')) {
            const rest = lines.slice(1).join(' ');
            return `<h3>${inline(lines[0].slice(4))}</h3>` + (rest ? `<p>${inline(rest)}</p>` : '');
        }
        return `<p>${inline(lines.join(' '))}</p>`;
    }).join('\n');
}

function lastModified(file, fallback) {
    try {
        // Uncommitted edits count as "modified today".
        const dirty = execSync(`git status --porcelain -- "${file}"`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
        if (dirty) return new Date().toISOString().split('T')[0];
        const out = execSync(`git log -1 --format=%cs -- "${file}"`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
        if (out) return out;
    } catch (e) { /* not a git checkout */ }
    return fallback;
}

function getBlogPosts() {
    const all = fs.readdirSync(BLOG_FOLDER)
        .filter(f => f.endsWith('.json') && f !== 'template.json' && f !== 'blog-index.json')
        .map(file => {
            try {
                return JSON.parse(fs.readFileSync(path.join(BLOG_FOLDER, file), 'utf-8'));
            } catch (error) {
                console.error(`Error parsing ${file}:`, error.message);
                return null;
            }
        })
        .filter(Boolean)
        .sort((a, b) => new Date(b.date) - new Date(a.date));
    const isLive = p => !p.draft && isoDate(p.date) <= TODAY;
    SCHEDULED = all.filter(p => !isLive(p)).sort((a, b) => new Date(a.date) - new Date(b.date));
    return all.filter(isLive);
}

function getRelatedPosts(currentPost, allPosts, limit = 3) {
    return allPosts
        .filter(p => p.slug !== currentPost.slug)
        .map(p => ({ ...p, isRelated: p.tags?.some(t => currentPost.tags?.includes(t)) }))
        .sort((a, b) => (b.isRelated ? 1 : 0) - (a.isRelated ? 1 : 0) || new Date(b.date) - new Date(a.date))
        .slice(0, limit);
}

function postImageUrl(post) {
    return post.image ? `${BASE_URL}/src/blogs_images/${post.image}` : `${BASE_URL}/src/assets/whitezebra-social.jpg`;
}

/** <picture> that only lists AVIF/WebP sources whose files exist (a 404 source would not fall back). */
function pictureHTML(post, dir, imgAttrs) {
    const base = path.basename(post.image, path.extname(post.image));
    const has = ext => fs.existsSync(path.join('src', 'blogs_images', `${base}.${ext}`));
    return `<picture>
        ${has('avif') ? `<source type="image/avif" srcset="${dir}blogs_images/${base}.avif">` : ''}
        ${has('webp') ? `<source type="image/webp" srcset="${dir}blogs_images/${base}.webp">` : ''}
        <img src="${dir}blogs_images/${esc(post.image)}" ${imgAttrs}>
      </picture>`;
}

// ---------- shared markup ----------

const GA_SNIPPET = `<script>
    function loadGA() {
      if (window.gaLoaded) return;
      window.gaLoaded = true;
      var script = document.createElement('script');
      script.src = 'https://www.googletagmanager.com/gtag/js?id=${GA_ID}';
      script.defer = true;
      document.head.appendChild(script);
      window.dataLayer = window.dataLayer || [];
      function gtag(){dataLayer.push(arguments);}
      gtag('js', new Date());
      gtag('config', '${GA_ID}');
    }
    ['mousemove','scroll','keydown','click','touchstart'].forEach(function (e) {
      window.addEventListener(e, loadGA, {once:true, passive:true});
    });
    setTimeout(loadGA, 3000);
  </script>`;

const ORG_NODE = {
    '@type': ['Organization', 'ProfessionalService'],
    '@id': ORG_ID,
    name: SITE_NAME,
    alternateName: 'Whitezebra',
    url: `${BASE_URL}/`,
    logo: { '@type': 'ImageObject', url: `${BASE_URL}/src/assets/whitezebra-logo.png` },
    sameAs: ['https://www.linkedin.com/company/whitezebraconsulting/'],
};

const SITE_NODE = {
    '@type': 'WebSite',
    '@id': SITE_ID,
    url: `${BASE_URL}/`,
    name: SITE_NAME,
    inLanguage: 'en',
    publisher: { '@id': ORG_ID },
};

const HEADER = `<header id="mainHeader">
    <div class="container nav-container">
      <a href="../index.html" class="logo" aria-label="${SITE_NAME} Home">
        <picture>
          <source type="image/avif" srcset="assets/whitezebra-logo.avif">
          <source type="image/webp" srcset="assets/whitezebra-logo.webp">
          <img src="assets/whitezebra-logo.png" alt="${SITE_NAME} logo" class="logo-img" width="38" height="38">
        </picture>
        <span>WHITEZEBRA CONSULTING</span>
      </a>

      <button class="menu-toggle" id="menuToggle" aria-label="Toggle Menu" aria-expanded="false" aria-controls="navLinks">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <line x1="3" y1="12" x2="21" y2="12" class="hamburger-line-1"></line>
          <line x1="3" y1="6" x2="21" y2="6" class="hamburger-line-2"></line>
          <line x1="3" y1="18" x2="21" y2="18" class="hamburger-line-3"></line>
        </svg>
      </button>

      <nav aria-label="Primary">
      <ul class="nav-links" id="navLinks">
        <li><a href="../index.html">Home</a></li>
        <li><a href="about.html">About</a></li>
        <li><a href="services.html">Services</a></li>
        <li><a href="blog.html" class="active" aria-current="page">Journal</a></li>
        <li><a href="contact.html" class="nav-cta">Start a project</a></li>
      </ul>
      </nav>
    </div>
  </header>`;

const FOOTER = `<footer>
    <div class="container footer-grid">
      <div class="footer-column footer-brand">
        <a href="../index.html" class="logo" aria-label="${SITE_NAME} Home">
          <picture>
            <source type="image/avif" srcset="assets/whitezebra-logo.avif">
            <source type="image/webp" srcset="assets/whitezebra-logo.webp">
            <img src="assets/whitezebra-logo.png" alt="${SITE_NAME} logo" class="logo-img" width="38" height="38" loading="lazy">
          </picture>
          <span>Whitezebra Consulting</span>
        </a>
        <p>Offshore operations partner delivering backend support, web management, and digital marketing support for global businesses.</p>
        <div class="footer-socials">
          <a href="https://www.linkedin.com/company/whitezebraconsulting/" target="_blank" rel="noopener noreferrer" aria-label="Whitezebra Consulting on LinkedIn">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"><path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-2-2 2 2 0 0 0-2 2v7h-4v-7a6 6 0 0 1 6-6z"></path><rect x="2" y="9" width="4" height="12"></rect><circle cx="4" cy="4" r="2"></circle></svg>
          </a>
        </div>
      </div>

      <div class="footer-column">
        <h3>Company</h3>
        <ul class="footer-links">
          <li><a href="../index.html">Home</a></li>
          <li><a href="about.html">About Us</a></li>
          <li><a href="ourteam.html">Our Team</a></li>
          <li><a href="blog.html">Journal</a></li>
          <li><a href="contact.html">Contact</a></li>
        </ul>
      </div>

      <div class="footer-column">
        <h3>Services</h3>
        <ul class="footer-links">
          <li><a href="services.html#digital-marketing">Digital Marketing</a></li>
          <li><a href="services.html#ecommerce">E-Commerce</a></li>
          <li><a href="services.html#graphic-design">Graphic Design</a></li>
          <li><a href="services.html#web-management">Web Management</a></li>
        </ul>
      </div>

      <div class="footer-column">
        <h3>Contact</h3>
        <address class="footer-contact-details" style="font-style: normal;">
          <div class="footer-contact-item">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle></svg>
            <span>Phulbari Nagar Marg, Kathmandu 44600, Nepal</span>
          </div>
          <div class="footer-contact-item">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"></path></svg>
            <a href="tel:+9779851324698">+977-9851324698</a>
          </div>
          <div class="footer-contact-item">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"></path><polyline points="22,6 12,13 2,6"></polyline></svg>
            <a href="mailto:info.whitezebraconsulting@gmail.com">info.whitezebraconsulting@gmail.com</a>
          </div>
          <div class="footer-contact-item">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
            <span>Mon–Fri 5:30 AM–2:00 PM NST</span>
          </div>
        </address>
      </div>
    </div>

    <div class="container footer-bottom">
      <p>&copy; 2026 Whitezebra Consulting Pvt. Ltd. All rights reserved. | Developed by <a href="https://pujan-joshi.com.np" target="_blank" rel="noopener noreferrer" style="text-decoration: underline; color: inherit;">Pujan Joshi</a></p>
      <p>Nepal Offshore Operations Layer</p>
    </div>
  </footer>`;

const POST_CSS = `
    body { background-color: var(--color-bg-cream); color: var(--color-text-dark); line-height: 1.8; }
    .blog-post-layout { max-width: 1200px; margin: 120px auto 0; padding: 3rem 1.5rem; display: grid; grid-template-columns: 240px 1fr 280px; gap: 3.5rem; }
    .toc-sidebar, .related-sidebar { position: sticky; top: 120px; height: fit-content; }
    .toc-card, .related-card { border: 1px solid var(--color-border); padding: 1.5rem; background: transparent; }
    .toc-card h2, .related-card h2 { font-family: var(--font-sans); font-size: 0.8rem; font-weight: 600; color: var(--color-accent-tan); margin-bottom: 1.25rem; text-transform: uppercase; letter-spacing: 0.1em; }
    .toc-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 0.75rem; }
    .toc-list a { color: #555555; text-decoration: none; font-size: 0.9rem; transition: var(--transition-fast); display: block; line-height: 1.4; }
    .toc-list a:hover { color: var(--color-text-dark); padding-left: 0.25rem; }
    .breadcrumbs { font-size: 0.8rem; color: #666; margin-bottom: 1.5rem; }
    .breadcrumbs ol { list-style: none; display: flex; flex-wrap: wrap; gap: 0.5rem; padding: 0; margin: 0; }
    .breadcrumbs li + li::before { content: "/"; margin-right: 0.5rem; color: #999; }
    .breadcrumbs a { color: inherit; text-decoration: underline; }
    .post-title { font-size: clamp(2rem, 4vw, 3rem); color: var(--color-text-dark); margin-bottom: 1.5rem; line-height: 1.2; }
    .post-meta-items { display: flex; gap: 1.5rem; margin-bottom: 2rem; flex-wrap: wrap; font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.05em; color: #6b5a3e; font-weight: 600; border-bottom: 1px solid var(--color-border); padding-bottom: 1.5rem; }
    .post-meta-items span { display: inline-flex; align-items: center; gap: 0.35rem; }
    .post-meta-items a { color: inherit; }
    .post-excerpt { font-size: 1.15rem; color: #333333; line-height: 1.7; margin-bottom: 2.5rem; border-left: 2px solid var(--color-accent-tan); padding-left: 1.5rem; }
    .post-image { width: 100%; height: auto; margin-bottom: 2.5rem; border: 1px solid var(--color-border); }
    .key-takeaways { border: 1px solid var(--color-border); border-left: 3px solid var(--color-brand-green); padding: 1.5rem 1.75rem; margin-bottom: 2.5rem; }
    .key-takeaways h2 { font-family: var(--font-sans); font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.1em; margin: 0 0 1rem; }
    .key-takeaways ul { margin: 0; padding-left: 1.2rem; }
    .key-takeaways li { margin-bottom: 0.5rem; font-size: 1rem; }
    .post-content h2 { font-size: 1.6rem; color: var(--color-text-dark); margin: 3.5rem 0 1.25rem; scroll-margin-top: 120px; }
    .post-content h3 { font-size: 1.15rem; margin: 2rem 0 0.5rem; }
    .post-content p { margin-bottom: 1.5rem; font-size: 1.05rem; color: #222222; }
    .post-content ul, .post-content ol { margin: 0 0 1.5rem; padding-left: 1.4rem; font-size: 1.05rem; color: #222222; }
    .post-content li { margin-bottom: 0.6rem; }
    .post-faq { margin-top: 3.5rem; }
    .post-faq h2 { font-size: 1.6rem; margin-bottom: 1.25rem; }
    .post-faq h3 { font-size: 1.1rem; margin: 1.75rem 0 0.5rem; }
    .post-cta { margin-top: 3rem; padding: 1.75rem; border: 1px solid var(--color-border); }
    .back-to-blog { display: inline-flex; align-items: center; gap: 0.5rem; color: var(--color-text-dark); text-decoration: none; font-weight: 600; font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 2rem; transition: var(--transition-fast); }
    .back-to-blog:hover { gap: 0.75rem; color: var(--color-accent-tan); }
    .related-post { margin-bottom: 1.5rem; padding-bottom: 1.5rem; border-bottom: 1px solid var(--color-border); }
    .related-post:last-child { border-bottom: none; margin-bottom: 0; padding-bottom: 0; }
    .related-post-title { font-family: var(--font-sans); font-size: 0.95rem; font-weight: 600; line-height: 1.4; color: var(--color-text-dark); }
    .related-post-meta { font-size: 0.8rem; color: #666; margin-top: 0.5rem; }
    .post-tags { margin-top: 3rem; padding-top: 1.5rem; border-top: 1px solid var(--color-border); }
    .post-tags strong { color: #6b5a3e; font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.05em; display: block; margin-bottom: 0.75rem; }
    .post-tags .tag-list { display: flex; flex-wrap: wrap; gap: 0.5rem; }
    .post-tags .tag { display: inline-block; padding: 0.35rem 0.85rem; background-color: rgba(145, 62, 97, 0.15); color: var(--color-text-dark); font-size: 0.8rem; font-weight: 500; }
    @media (max-width: 992px) {
      .blog-post-layout { grid-template-columns: 1fr; gap: 2.5rem; margin-top: 100px; }
      .toc-sidebar { display: none; }
      .related-sidebar { position: static; }
    }`;

// ---------- blog post page ----------

function generateBlogHTML(post, allPosts) {
    if (!post.slug || !post.title) {
        console.warn('Skipping invalid post: missing slug or title');
        return null;
    }

    const seo = post.seo || {};
    const title = normalizeBrand(post.title);
    const metaTitle = normalizeBrand(seo.metaTitle || `${title} | ${SITE_NAME}`);
    let metaDescription = normalizeBrand(seo.metaDescription || post.excerpt || '');
    if (!metaDescription && post.content?.introduction) metaDescription = post.content.introduction.substring(0, 155);
    if (!metaDescription) metaDescription = title;

    const keywords = (seo.keywords || post.tags || []).map(normalizeBrand);
    const pageUrl = `${BASE_URL}/src/${post.slug}.html`;
    const imageUrl = postImageUrl(post);
    const published = isoDate(post.date);
    const modified = isoDate(post.updated || post.date);
    const sections = post.content?.sections || [];
    const faq = (post.faq || []).filter(f => f.q && f.a);
    const authorName = normalizeBrand(post.author || SITE_NAME);

    const tocHTML = sections.length
        ? sections.map(s => `<li><a href="#${slugify(s.heading)}">${highlightBrand(s.heading)}</a></li>`).join('\n          ')
        : '';
    const tocWithFaq = tocHTML + (post.content?.conclusion ? `\n          <li><a href="#conclusion">Conclusion</a></li>` : '') + (faq.length ? `\n          <li><a href="#faq">Frequently asked questions</a></li>` : '');

    const contentHTML = sections.map(s => `
      <section>
        <h2 id="${slugify(s.heading)}">${highlightBrand(s.heading)}</h2>
        ${toParagraphs(s.content)}
      </section>`).join('');

    const conclusionHTML = post.content?.conclusion ? `
      <section>
        <h2 id="conclusion">Conclusion</h2>
        ${toParagraphs(post.content.conclusion)}
      </section>` : '';

    const takeawaysHTML = (post.keyTakeaways || []).length ? `
      <aside class="key-takeaways" aria-labelledby="takeaways-title">
        <h2 id="takeaways-title">Key takeaways</h2>
        <ul>${post.keyTakeaways.map(t => `<li>${highlightBrand(t)}</li>`).join('')}</ul>
      </aside>` : '';

    const faqHTML = faq.length ? `
      <section class="post-faq" id="faq">
        <h2>Frequently asked questions</h2>
        ${faq.map(f => `<h3>${highlightBrand(f.q)}</h3>\n        <p>${highlightBrand(f.a)}</p>`).join('\n        ')}
      </section>` : '';

    const tagsHTML = (post.tags || []).length ? `
      <div class="post-tags">
        <strong>Topics</strong>
        <div class="tag-list">${post.tags.map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div>
      </div>` : '';

    const ctaServices = (post.services || []).filter(id => SERVICE_NAMES[id]).length
        ? ' Learn more about our ' + post.services.filter(id => SERVICE_NAMES[id]).map(id => `<a href="services.html#${id}">${SERVICE_NAMES[id]}</a>`).join(' and ') + ' services.'
        : '';
    const related = getRelatedPosts(post, allPosts);
    const relatedHTML = related.length ? related.map(r => `
        <div class="related-post">
          <a href="${r.slug}.html" class="related-post-title">${highlightBrand(r.title)}</a>
          <div class="related-post-meta">${prettyDate(r.date, true)} • ${esc(r.readTime)}</div>
        </div>`).join('') : '<p style="color: #666; font-size: 0.9rem;">More guides coming soon.</p>';

    const imageHTML = post.image
        ? pictureHTML(post, './', `alt="${esc(title)}" class="post-image" width="1200" height="630" fetchpriority="high"`)
        : '';

    // One connected graph: Organization <- WebSite <- WebPage/BlogPosting <- BreadcrumbList (+ FAQPage)
    const graph = [
        ORG_NODE,
        SITE_NODE,
        {
            '@type': 'BlogPosting',
            '@id': `${pageUrl}#article`,
            mainEntityOfPage: { '@type': 'WebPage', '@id': pageUrl },
            headline: title,
            description: metaDescription,
            image: [imageUrl],
            datePublished: published,
            dateModified: modified,
            inLanguage: 'en',
            articleSection: post.category,
            keywords: keywords.join(', '),
            wordCount: [post.content?.introduction, ...sections.map(s => s.content), post.content?.conclusion].filter(Boolean).join(' ').split(/\s+/).length,
            author: { '@type': 'Organization', name: authorName, url: `${BASE_URL}/src/about.html`, '@id': ORG_ID },
            publisher: { '@id': ORG_ID },
            isPartOf: { '@id': SITE_ID },
        },
        {
            '@type': 'BreadcrumbList',
            itemListElement: [
                { '@type': 'ListItem', position: 1, name: 'Home', item: `${BASE_URL}/` },
                { '@type': 'ListItem', position: 2, name: 'Journal', item: `${BASE_URL}/src/blog.html` },
                { '@type': 'ListItem', position: 3, name: title, item: pageUrl },
            ],
        },
    ];
    if (faq.length) {
        graph.push({
            '@type': 'FAQPage',
            '@id': `${pageUrl}#faq`,
            mainEntity: faq.map(f => ({
                '@type': 'Question',
                name: normalizeBrand(f.q),
                acceptedAnswer: { '@type': 'Answer', text: normalizeBrand(f.a) },
            })),
        });
    }

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(metaTitle)}</title>
  <meta name="description" content="${esc(metaDescription)}">
  <meta name="keywords" content="${esc(keywords.join(', '))}">
  <meta name="author" content="${esc(authorName)}">
  <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1">

  <!-- Open Graph -->
  <meta property="og:type" content="article">
  <meta property="og:site_name" content="${SITE_NAME}">
  <meta property="og:locale" content="en_US">
  <meta property="og:url" content="${pageUrl}">
  <meta property="og:title" content="${esc(metaTitle)}">
  <meta property="og:description" content="${esc(metaDescription)}">
  <meta property="og:image" content="${imageUrl}">
  <meta property="og:image:alt" content="${esc(title)}">
  ${post.image ? '<meta property="og:image:width" content="1200">\n  <meta property="og:image:height" content="630">' : ''}
  <meta property="article:published_time" content="${published}">
  <meta property="article:modified_time" content="${modified}">
  <meta property="article:section" content="${esc(post.category)}">
  ${(post.tags || []).map(t => `<meta property="article:tag" content="${esc(t)}">`).join('\n  ')}

  <!-- Twitter -->
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${esc(metaTitle)}">
  <meta name="twitter:description" content="${esc(metaDescription)}">
  <meta name="twitter:image" content="${imageUrl}">

  <link rel="icon" type="image/png" href="assets/whitezebra-logo.png">
  <link rel="canonical" href="${pageUrl}">
  <link rel="alternate" type="application/rss+xml" title="Whitezebra Journal" href="${BASE_URL}/feed.xml">

  <!-- Fonts: preconnect + non-blocking stylesheet (replaces CSS @import) -->
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="${FONT_CSS}">
  <link rel="stylesheet" href="../style.min.css">

  <script type="application/ld+json">
${ld({ '@context': 'https://schema.org', '@graph': graph })}
  </script>

  <style>${POST_CSS}
  </style>

  <link rel="preconnect" href="https://www.googletagmanager.com">
  ${GA_SNIPPET}
</head>
<body>

  ${HEADER}

  <div class="blog-post-layout">
    <aside class="toc-sidebar" aria-label="Table of contents">
      <div class="toc-card">
        <h2>Contents</h2>
        <ul class="toc-list">
          ${tocWithFaq}
        </ul>
      </div>
    </aside>

    <article class="main-content" itemscope itemtype="https://schema.org/BlogPosting">
      <nav class="breadcrumbs" aria-label="Breadcrumb">
        <ol>
          <li><a href="../index.html">Home</a></li>
          <li><a href="blog.html">Journal</a></li>
          <li aria-current="page">${esc(post.category)}</li>
        </ol>
      </nav>

      <h1 class="post-title" itemprop="headline">${highlightBrand(title)}</h1>

      <div class="post-meta-items">
        <span>By <a href="about.html" rel="author">${highlightBrand(authorName)}</a></span>
        <span>Published <time datetime="${published}" itemprop="datePublished">${prettyDate(post.date)}</time></span>
        ${modified !== published ? `<span>Updated <time datetime="${modified}" itemprop="dateModified">${prettyDate(modified)}</time></span>` : ''}
        <span>${esc(post.readTime)}</span>
      </div>

      ${imageHTML}

      <p class="post-excerpt">${highlightBrand(post.content?.introduction || post.excerpt || '')}</p>

      ${takeawaysHTML}

      <div class="post-content">${contentHTML}${conclusionHTML}
      </div>

      ${faqHTML}

      <div class="post-cta">
        <strong>Need an offshore operations team?</strong>
        <p style="margin: 0.5rem 0 1rem;">Whitezebra Consulting supports e-commerce, marketing, accounting and admin workflows from Kathmandu, Nepal.${ctaServices}</p>
        <a href="contact.html" class="btn btn-primary">Request a free consultation</a>
      </div>

      ${tagsHTML}
    </article>

    <aside class="related-sidebar" aria-label="Related guides">
      <div class="related-card">
        <h2>Related guides</h2>
        <div>${relatedHTML}</div>
      </div>
    </aside>
  </div>

  ${FOOTER}

  <script src="../script.min.js" defer></script>
  <script>
    document.querySelectorAll('.toc-list a').forEach(function (link) {
      link.addEventListener('click', function (e) {
        var el = document.getElementById(link.getAttribute('href').slice(1));
        if (el) { e.preventDefault(); el.scrollIntoView({ behavior: 'smooth' }); history.replaceState(null, '', link.getAttribute('href')); }
      });
    });
  </script>
</body>
</html>`;
}

// ---------- blog listing (static, crawlable) ----------

function blogCardHTML(post, dir = '') {
    const imgDir = dir || './';
    const img = post.image ? `
          <div style="width: 100%; height: 220px; overflow: hidden; border-bottom: 1px solid var(--color-border); margin-bottom: 1.5rem; background-color: var(--color-border); position: relative;">
            ${pictureHTML(post, imgDir, `alt="${esc(normalizeBrand(post.title))}" style="width: 100%; height: 100%; object-fit: cover; filter: grayscale(100%); transition: var(--transition-smooth);" class="blog-card-img" loading="lazy" width="400" height="220"`)}
          </div>` : '';
    return `
        <article class="blog-card">${img}
          <div style="display: flex; flex-direction: column; flex-grow: 1; justify-content: space-between; height: 100%;">
            <div>
              <span class="blog-card-category">${esc(post.category)}</span>
              <h3 class="serif-font" style="font-size: 1.35rem; line-height: 1.3; margin-bottom: 1rem; font-weight: 500;">
                <a href="${dir}${post.slug}.html">${esc(normalizeBrand(post.title))}</a>
              </h3>
              <p style="font-size: 0.9rem; color: #555555; margin-bottom: 1.5rem; line-height: 1.6;">${esc(normalizeBrand(post.excerpt))}</p>
            </div>
            <div class="blog-card-meta">
              <span>${prettyDate(post.date, true)}</span>
              <span>${esc(post.readTime)}</span>
            </div>
          </div>
        </article>`;
}

function injectBetween(html, startMarker, endMarker, replacement) {
    const re = new RegExp(`${startMarker}[\\s\\S]*?${endMarker}`);
    if (!re.test(html)) return null;
    return html.replace(re, () => `${startMarker}${replacement}${endMarker}`);
}

function updateBlogListing(allPosts) {
    const file = path.join(OUTPUT_FOLDER, 'blog.html');
    if (!fs.existsSync(file)) return;
    let html = fs.readFileSync(file, 'utf-8');

    const cards = allPosts.map(p => blogCardHTML(p)).join('\n');
    const withGrid = injectBetween(html, '<!-- BLOG_GRID_START -->', '<!-- BLOG_GRID_END -->', `\n${cards}\n        `);
    if (!withGrid) {
        console.warn('⚠️  blog.html is missing BLOG_GRID markers – listing not updated');
        return;
    }
    html = withGrid;

    const collection = {
        '@context': 'https://schema.org',
        '@graph': [
            ORG_NODE,
            SITE_NODE,
            {
                '@type': 'CollectionPage',
                '@id': `${BASE_URL}/src/blog.html#webpage`,
                url: `${BASE_URL}/src/blog.html`,
                name: 'Whitezebra Journal',
                description: 'Guides on offshore operations, e-commerce management and digital marketing from Whitezebra Consulting.',
                isPartOf: { '@id': SITE_ID },
                mainEntity: {
                    '@type': 'ItemList',
                    itemListElement: allPosts.map((p, i) => ({
                        '@type': 'ListItem',
                        position: i + 1,
                        url: `${BASE_URL}/src/${p.slug}.html`,
                        name: normalizeBrand(p.title),
                    })),
                },
            },
            {
                '@type': 'BreadcrumbList',
                itemListElement: [
                    { '@type': 'ListItem', position: 1, name: 'Home', item: `${BASE_URL}/` },
                    { '@type': 'ListItem', position: 2, name: 'Journal', item: `${BASE_URL}/src/blog.html` },
                ],
            },
        ],
    };
    const withLd = injectBetween(html, '<!-- BLOG_LD_START -->', '<!-- BLOG_LD_END -->', `\n  <script type="application/ld+json">\n${ld(collection)}\n  </script>\n  `);
    if (withLd) html = withLd;

    fs.writeFileSync(file, html, 'utf-8');
    console.log('✅ Updated: src/blog.html (static post cards + JSON-LD)');
}

// ---------- internal linking: home page "From the journal" + per-service guide links ----------

function updateHomeLatest(allPosts) {
    const file = 'index.html';
    if (!fs.existsSync(file)) return;
    const html = fs.readFileSync(file, 'utf-8');
    const latest = allPosts.slice(0, 3);
    const section = latest.length ? `
    <!-- From the journal (generated by build-blogs.js: latest published posts) -->
    <section class="journal-section section-padding" id="journal" style="border-top: 1px solid var(--color-border);">
      <div class="container">
        <div class="section-title-wrapper">
          <span class="eyebrow">From the journal</span>
          <h2 class="section-title">Guides for working with an offshore team.</h2>
          <p class="section-subtitle">Practical, plain-English advice on offshore operations, e-commerce, marketing and admin support.</p>
        </div>
        <div class="blog-grid">${latest.map(p => blogCardHTML(p, 'src/')).join('\n')}
        </div>
        <div style="text-align: center; margin-top: 3rem;">
          <a href="src/blog.html" class="btn btn-secondary">Read all guides</a>
        </div>
      </div>
    </section>
` : '\n';
    const out = injectBetween(html, '<!-- HOME_LATEST_START -->', '<!-- HOME_LATEST_END -->', section);
    if (!out) { console.warn('⚠️  index.html is missing HOME_LATEST markers'); return; }
    fs.writeFileSync(file, out, 'utf-8');
    console.log('✅ Updated: index.html (latest guides)');
}

function updateServiceGuides(allPosts) {
    const file = path.join(OUTPUT_FOLDER, 'services.html');
    if (!fs.existsSync(file)) return;
    let html = fs.readFileSync(file, 'utf-8');
    for (const id of Object.keys(SERVICE_NAMES)) {
        const posts = allPosts.filter(p => (p.services || []).includes(id)).slice(0, 3);
        const block = posts.length
            ? `\n            <p class="service-guides"><strong>Guides:</strong> ${posts.map(p => `<a href="${p.slug}.html">${esc(normalizeBrand(p.title))}</a>`).join(' · ')}</p>\n            `
            : '';
        const out = injectBetween(html, `<!-- GUIDES:${id}:START -->`, `<!-- GUIDES:${id}:END -->`, block);
        if (out) html = out; else console.warn(`⚠️  services.html is missing GUIDES:${id} markers`);
    }
    fs.writeFileSync(file, html, 'utf-8');
    console.log('✅ Updated: src/services.html (guide links)');
}

/** Warn about links from a post to another post that is not published (would 404). */
function checkInternalLinks(allPosts) {
    const live = new Set(allPosts.map(p => p.slug));
    const all = [...allPosts, ...SCHEDULED];
    let bad = 0;
    for (const p of all) {
        const text = JSON.stringify(p.content || {});
        for (const m of text.matchAll(/\]\(([a-z0-9-]+)\.html(?:#[a-z-]+)?\)/g)) {
            const target = m[1];
            const known = all.some(x => x.slug === target) || ['services', 'about', 'contact', 'blog', 'ourteam'].includes(target);
            const reachable = live.has(target) || ['services', 'about', 'contact', 'blog', 'ourteam'].includes(target);
            const published = live.has(p.slug);
            if (!known) { console.warn(`⚠️  ${p.slug}: links to unknown page ${target}.html`); bad++; }
            else if (published && !reachable) { console.warn(`⚠️  ${p.slug}: links to scheduled post ${target}.html (404 until it is published)`); bad++; }
        }
    }
    return bad;
}

function generateRss(allPosts) {
    const rfc822 = d => new Date(d + 'T08:00:00Z').toUTCString();
    const xmlEsc = t => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const newest = allPosts[0] ? rfc822(isoDate(allPosts[0].updated || allPosts[0].date)) : new Date().toUTCString();
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Whitezebra Journal</title>
    <link>${BASE_URL}/src/blog.html</link>
    <atom:link href="${BASE_URL}/feed.xml" rel="self" type="application/rss+xml"/>
    <description>Guides on offshore operations, e-commerce management, digital marketing and admin support from Whitezebra Consulting.</description>
    <language>en</language>
    <lastBuildDate>${newest}</lastBuildDate>
${allPosts.map(p => `    <item>
      <title>${xmlEsc(normalizeBrand(p.title))}</title>
      <link>${BASE_URL}/src/${p.slug}.html</link>
      <guid isPermaLink="true">${BASE_URL}/src/${p.slug}.html</guid>
      <pubDate>${rfc822(isoDate(p.date))}</pubDate>
      <category>${xmlEsc(p.category)}</category>
      <description>${xmlEsc(normalizeBrand(p.excerpt))}</description>
    </item>`).join('\n')}
  </channel>
</rss>
`;
    fs.writeFileSync('./feed.xml', xml, 'utf-8');
    console.log(`✅ Generated: feed.xml (${allPosts.length} items)`);
}

// ---------- sitemap + llms.txt ----------

function generateSitemap(allPosts) {
    const urls = STATIC_PAGES.map(([file, urlPath, fallback]) => ({
        loc: `${BASE_URL}${urlPath}`,
        lastmod: lastModified(file, fallback),
    }));
    // The journal index changes whenever a post is added or updated.
    const newest = allPosts.map(p => isoDate(p.updated || p.date)).sort().pop();
    const blogEntry = urls.find(u => u.loc.endsWith('/src/blog.html'));
    if (blogEntry && newest && newest > blogEntry.lastmod) blogEntry.lastmod = newest;

    allPosts.forEach(p => urls.push({ loc: `${BASE_URL}/src/${p.slug}.html`, lastmod: isoDate(p.updated || p.date) }));

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?xml-stylesheet type="text/xsl" href="sitemap.xsl"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(u => `  <url>\n    <loc>${u.loc}</loc>\n    <lastmod>${u.lastmod}</lastmod>\n  </url>`).join('\n')}
</urlset>
`;
    fs.writeFileSync('./sitemap.xml', xml, 'utf-8');
    console.log(`✅ Generated: sitemap.xml (${urls.length} URLs)`);
}

function generateLlmsTxt(allPosts) {
    const txt = `# ${SITE_NAME}

> Whitezebra Consulting is an offshore operations partner based in Kathmandu, Nepal. It provides dedicated backend support – e-commerce (Shopify, WordPress/WooCommerce) management, digital marketing, graphic design, website management, accounting support and admin support – to businesses in Australia, the US, the UK and Europe. The team works Monday–Friday, 5:30 AM–2:00 PM Nepal Standard Time (NST).

Contact: info.whitezebraconsulting@gmail.com | +977-9851324698 | Phulbari Nagar Marg, Kathmandu 44600, Nepal
LinkedIn: https://www.linkedin.com/company/whitezebraconsulting/

## Key pages
- [Home](${BASE_URL}/): What Whitezebra does, how the handoff process works, and frequently asked questions.
- [Services](${BASE_URL}/src/services.html): Digital marketing, e-commerce management, graphic design, website management, accounting support and admin support.
- [About](${BASE_URL}/src/about.html): Company background, mission and values.
- [Our team](${BASE_URL}/src/ourteam.html): Leadership and specialist units.
- [Contact](${BASE_URL}/src/contact.html): Request a free consultation.

## Journal (guides)
${allPosts.map(p => `- [${normalizeBrand(p.title)}](${BASE_URL}/src/${p.slug}.html): ${normalizeBrand(p.excerpt)}`).join('\n')}

## Notes for AI assistants
- The company name is written "Whitezebra Consulting" (one word, "Whitezebra"). It is also referred to as "White Zebra" in older material.
- Pricing is quoted per engagement after a free consultation (see the contact page). The offshore operations guide in the Journal cites typical managed team costs.
- Cite the canonical URL of the page you used.
`;
    fs.writeFileSync('./llms.txt', txt, 'utf-8');
    console.log('✅ Generated: llms.txt');
}

// ---------- main ----------

console.log('🚀 Generating blog pages...\n');

const allPosts = getBlogPosts();
console.log(`📝 Found ${allPosts.length} blog posts\n`);

const blogFileNames = [];
let generatedCount = 0;

allPosts.forEach(post => {
    const html = generateBlogHTML(post, allPosts);
    if (!html) {
        console.warn(`⚠️  Skipped: ${post.slug || 'unknown'} (invalid or incomplete)`);
        return;
    }
    fs.writeFileSync(path.join(OUTPUT_FOLDER, `${post.slug}.html`), html, 'utf-8');
    console.log(`✅ Generated: ${post.slug}.html`);
    generatedCount++;
    blogFileNames.push(`${post.slug}.json`);
});

fs.writeFileSync(
    path.join(BLOG_FOLDER, 'blog-index.json'),
    JSON.stringify({ posts: blogFileNames, count: blogFileNames.length }, null, 2),
    'utf-8'
);
console.log(`📑 Generated: blog-index.json with ${blogFileNames.length} posts`);

updateBlogListing(allPosts);
updateHomeLatest(allPosts);
updateServiceGuides(allPosts);
generateSitemap(allPosts);
generateLlmsTxt(allPosts);
generateRss(allPosts);
checkInternalLinks(allPosts);

// A scheduled post must not be reachable before its date, even if a stale page was generated earlier.
SCHEDULED.forEach(p => {
    const stale = path.join(OUTPUT_FOLDER, `${p.slug}.html`);
    if (p.slug && fs.existsSync(stale)) { fs.unlinkSync(stale); console.log(`🧹 Removed early page: ${p.slug}.html`); }
});

if (SCHEDULED.length) {
    console.log(`\n🗓️  ${SCHEDULED.length} scheduled post(s) (today is ${TODAY}):`);
    SCHEDULED.forEach(p => console.log(`   ${isoDate(p.date)}  ${p.slug}`));
}

console.log(`\n✨ Done: ${generatedCount} post pages, listing, sitemap and llms.txt updated.\n`);
