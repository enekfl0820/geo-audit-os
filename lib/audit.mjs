/**
 * GEO Audit Engine — technical AI-visibility (GEO) audit.
 *
 * Zero dependencies. Node 18+ (global fetch) or any runtime with fetch.
 * What it measures: what an AI crawler can reach and how citable the page is.
 * What it does NOT do: query ChatGPT/Gemini/Perplexity. Engine-level visibility
 * is measured by batch/multi-engine.mjs with your own API keys.
 *
 * Every point is earned from an observation recorded in `evidence`.
 * Nothing here is a guess about rankings or traffic.
 */

const UA = 'GEOScan/1.0 (+https://review-reply-studio-liard.vercel.app/geo-check.html; technical AI-readiness audit)';
const TIMEOUT_MS = 15000;
const MAX_BYTES = 3_000_000;

const AI_BOTS = [
  { key: 'gptbot', label: 'GPTBot (OpenAI training)', points: 5, importance: 'high' },
  { key: 'claudebot', label: 'ClaudeBot (Anthropic)', points: 4, importance: 'high' },
  { key: 'perplexitybot', label: 'PerplexityBot', points: 3, importance: 'high' },
  { key: 'google-extended', label: 'Google-Extended (Gemini/Vertex)', points: 3, importance: 'high' },
  { key: 'oai-searchbot', label: 'OAI-SearchBot (ChatGPT search)', points: 2, importance: 'medium' },
  { key: 'ccbot', label: 'CCBot (Common Crawl)', points: 2, importance: 'medium' },
  { key: 'bingbot', label: 'Bingbot (Copilot index)', points: 2, importance: 'medium' },
];

/* ------------------------------------------------------------------ */
/* fetching                                                           */
/* ------------------------------------------------------------------ */

export function normalizeTarget(input) {
  let raw = String(input || '').trim();
  if (!raw) throw new Error('Enter a domain, for example stripe.com');
  if (!/^https?:\/\//i.test(raw)) raw = 'https://' + raw;
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('That does not look like a domain. Try example.com');
  }
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) && u.hostname !== 'localhost') {
    throw new Error('That does not look like a domain. Try example.com');
  }
  u.hash = '';
  return { origin: u.origin, host: u.hostname.replace(/^www\./, ''), url: u.toString() };
}

async function fetchResource(url, { accept = '*/*' } = {}) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': UA, accept, 'accept-language': 'en-US,en;q=0.9' },
    });
    const buf = await res.arrayBuffer();
    const bytes = Math.min(buf.byteLength, MAX_BYTES);
    const body = new TextDecoder('utf-8', { fatal: false }).decode(buf.slice(0, bytes));
    return {
      ok: res.ok,
      status: res.status,
      finalUrl: res.url || url,
      contentType: res.headers.get('content-type') || '',
      body,
      bytes: buf.byteLength,
      ms: Date.now() - started,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      finalUrl: url,
      contentType: '',
      body: '',
      bytes: 0,
      ms: Date.now() - started,
      error: err.name === 'AbortError' ? 'timeout' : String(err.message || err),
    };
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* robots.txt                                                         */
/* ------------------------------------------------------------------ */

export function parseRobots(text) {
  const groups = [];
  let current = null;
  let inAgents = false;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === 'user-agent') {
      if (!inAgents || !current) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      inAgents = true;
    } else if (field === 'allow' || field === 'disallow') {
      if (!current) {
        current = { agents: ['*'], rules: [] };
        groups.push(current);
      }
      current.rules.push({ type: field, path: value || '/', length: (value || '/').length });
      inAgents = false;
    } else if (field === 'sitemap') {
      groups.sitemaps = groups.sitemaps || [];
      groups.sitemaps.push(value);
      inAgents = false;
    } else {
      inAgents = false;
    }
  }
  groups.sitemaps = groups.sitemaps || [];
  return groups;
}

/**
 * Returns { state: 'allowed'|'blocked'|'unmentioned', rule } for a bot token.
 * Longest matching rule wins (RFC 9309); Allow wins a tie.
 */
export function botAccess(groups, botToken) {
  const token = botToken.toLowerCase();
  const exact = groups.filter((g) => g.agents.some((a) => a === token));
  const wildcard = groups.filter((g) => g.agents.includes('*'));
  const applicable = exact.length ? exact : wildcard;
  if (!applicable.length) return { state: 'unmentioned', rule: null, declared: false };
  const rules = applicable.flatMap((g) => g.rules).filter((r) => r.path !== '');
  // Only a rule that covers the site root can affect the home page.
  const matching = rules
    .filter((r) => ruleMatches('/', r.path))
    .sort((a, b) => b.length - a.length || (a.type === 'allow' ? -1 : 1));
  if (!matching.length) return { state: 'unmentioned', rule: null, declared: false };
  const pick = matching[0];
  if (pick.type === 'disallow') return { state: 'blocked', rule: pick.path, declared: true };
  return { state: 'allowed', rule: pick.path, declared: true };
}

function ruleMatches(path, rulePath) {
  // robots.txt paths support * wildcards and an optional $ end anchor.
  const anchored = rulePath.endsWith('$');
  const body = anchored ? rulePath.slice(0, -1) : rulePath;
  if (body === '') return false;
  const pattern = body
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  try {
    return new RegExp('^' + pattern + (anchored ? '$' : '')).test(path);
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* HTML analysis                                                      */
/* ------------------------------------------------------------------ */

function decodeEntities(s) {
  return String(s)
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function attr(attrs, name) {
  const m = attrs.match(new RegExp(name + '\\s*=\\s*("([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i'));
  return m ? decodeEntities(m[2] ?? m[3] ?? m[4] ?? '') : '';
}

export function parseHtml(html) {
  const src = String(html || '');
  const head = (src.match(/<head[^>]*>([\s\S]*?)<\/head>/i) || [, src])[1];
  // React 19 and other streaming renderers can flush <head> early and append
  // metadata later in the document, so fall back to a document-wide search.
  const titleInHead = (head.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  const titleRaw = titleInHead !== undefined ? titleInHead : ((src.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [, ''])[1]);
  const title = decodeEntities(titleRaw).replace(/\s+/g, ' ').trim();

  const metas = [];
  for (const m of src.matchAll(/<meta\b([^>]*)>/gi)) metas.push(m[1]);
  const meta = (name) => {
    for (const a of metas) {
      const key = (attr(a, 'name') || attr(a, 'property') || attr(a, 'itemprop') || '').toLowerCase();
      if (key === name.toLowerCase()) return attr(a, 'content');
    }
    return '';
  };

  const canonical = (src.match(/<link\b[^>]*rel\s*=\s*["']?canonical["']?[^>]*>/i) || [''])[0];
  const canonicalHref = canonical ? attr(canonical, 'href') : '';

  const htmlLang = (src.match(/<html\b([^>]*)>/i) || [, ''])[1];
  const lang = attr(htmlLang, 'lang');

  const headings = [];
  for (const m of src.matchAll(/<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/gi)) {
    const text = decodeEntities(m[2].replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (text) headings.push({ level: Number(m[1]), text });
  }

  const jsonLdBlocks = [];
  for (const m of src.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    jsonLdBlocks.push(m[1].trim());
  }

  const withoutNoise = src
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const bodyMatch = withoutNoise.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  const bodyHtml = bodyMatch ? bodyMatch[1] : withoutNoise;
  const bodyText = decodeEntities(bodyHtml.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  const wordCount = bodyText ? bodyText.split(/\s+/).length : 0;

  const links = [];
  for (const m of bodyHtml.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attr(m[1], 'href');
    if (!href || /^(#|mailto:|tel:|javascript:)/i.test(href)) continue;
    links.push({ href, text: decodeEntities(m[2].replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim(), rel: attr(m[1], 'rel') });
  }

  const lists = (bodyHtml.match(/<(ul|ol)\b/gi) || []).length;
  const tables = (bodyHtml.match(/<table\b/gi) || []).length;
  const timeTags = [...src.matchAll(/<time\b([^>]*)>/gi)].map((m) => attr(m[1], 'datetime') || attr(m[1], 'datePublished'));
  const images = (bodyHtml.match(/<img\b/gi) || []).length;
  const imagesWithAlt = [...bodyHtml.matchAll(/<img\b([^>]*)>/gi)].filter((m) => attr(m[1], 'alt').trim().length > 0).length;
  const mainLandmark = /<main\b/i.test(bodyHtml);
  const articleTag = /<article\b/i.test(bodyHtml);
  const firstParagraph = (() => {
    const m = bodyHtml.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);
    if (!m) return '';
    return decodeEntities(m[1].replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  })();

  const authorMeta = meta('author') || meta('article:author') || meta('twitter:creator');
  const publishDate =
    meta('article:published_time') || meta('datepublished') || meta('date') || timeTags[0] || '';
  const modifiedDate = meta('article:modified_time') || meta('datemodified') || timeTags[1] || '';

  return {
    title,
    metaDescription: meta('description'),
    ogTitle: meta('og:title'),
    ogDescription: meta('og:description'),
    ogImage: meta('og:image'),
    ogSiteName: meta('og:site_name'),
    twitterCard: meta('twitter:card'),
    robotsMeta: meta('robots'),
    canonicalHref,
    lang,
    headings,
    jsonLdBlocks,
    bodyText,
    firstParagraph,
    wordCount,
    links,
    lists,
    tables,
    timeTags,
    images,
    imagesWithAlt,
    mainLandmark,
    articleTag,
    authorMeta,
    publishDate,
    modifiedDate,
  };
}

const QUESTION_RE = /^(how|what|why|when|where|which|who|can|does|do|is|are|should|will)\b/i;

export function analyzeJsonLd(blocks, host) {
  const nodes = [];
  const invalid = [];
  for (const raw of blocks) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      invalid.push(raw.slice(0, 120));
      continue;
    }
    const collect = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) return node.forEach(collect);
      if (node['@graph']) node['@graph'].forEach(collect);
      if (node['@type']) nodes.push(node);
    };
    collect(parsed);
  }
  const types = new Set();
  for (const n of nodes) {
    const t = Array.isArray(n['@type']) ? n['@type'] : [n['@type']];
    t.filter(Boolean).forEach((x) => types.add(String(x)));
  }
  const org = nodes.find((n) => {
    const t = [].concat(n['@type'] || []).map(String);
    return t.some((x) => /^(Organization|LocalBusiness|Corporation|ProfessionalService|MedicalBusiness|Dentist|LegalService|RealEstateAgent|Store|OnlineStore)$/.test(x));
  });
  const orgComplete = Boolean(org && org.name && (org.url || org['@id'] || org.logo));
  const orgIdentity = Boolean(org && (org.sameAs || org.logo || org.address));
  const faq = nodes.find((n) => [].concat(n['@type'] || []).map(String).some((x) => /FAQPage|QAPage/.test(x)));
  const article = nodes.find((n) => [].concat(n['@type'] || []).map(String).some((x) => /^(Article|BlogPosting|NewsArticle|TechArticle)$/.test(x)));
  const supporting = ['WebSite', 'WebPage', 'BreadcrumbList', 'Product', 'Service', 'Person', 'HowTo', 'SoftwareApplication', 'Offer'].filter((t) => types.has(t));

  // Simple shape validation: JSON-LD that parses but has no name/url is a shell.
  const shells = nodes.filter((n) => !n.name && !n.url && !n['@id']).length;

  return {
    nodes: nodes.length,
    invalid,
    types: [...types],
    org: org || null,
    orgComplete,
    orgIdentity,
    orgName: org && org.name ? String(org.name) : '',
    orgUrl: org && org.url ? String(org.url) : '',
    sameAs: org && Array.isArray(org.sameAs) ? org.sameAs.length : 0,
    faq: Boolean(faq),
    faqQuestions: faq && Array.isArray(faq.mainEntity) ? faq.mainEntity.length : 0,
    article: Boolean(article),
    supporting,
    shells,
    host,
  };
}

export function analyzeLlmsTxt(text) {
  const t = String(text || '').trim();
  if (!t) return { present: false, hasTitle: false, links: 0, sections: 0, bytes: 0 };
  const lines = t.split(/\r?\n/);
  const hasTitle = /^#\s+\S/.test(lines.find((l) => l.trim().startsWith('#')) || '');
  const links = (t.match(/\[[^\]]+\]\([^)]+\)/g) || []).length;
  const sections = lines.filter((l) => /^#{2,3}\s+\S/.test(l)).length;
  return { present: true, hasTitle, links, sections, bytes: Buffer.byteLength(t) };
}

/* ------------------------------------------------------------------ */
/* score                                                              */
/* ------------------------------------------------------------------ */

const CATEGORIES = [
  { id: 'crawl', label: 'AI crawler access', weight: 25, max: 25 },
  { id: 'llms', label: 'llms.txt discovery file', weight: 10, max: 10 },
  { id: 'schema', label: 'Structured data (Schema.org)', weight: 20, max: 20 },
  { id: 'entity', label: 'Entity & meta clarity', weight: 20, max: 20 },
  { id: 'citable', label: 'Citation readiness', weight: 25, max: 25 },
];

function check(id, category, label, points, max, status, evidence, fix) {
  return { id, category, label, points, max, status, evidence, fix };
}

export function scoreAudit(data, host) {
  const checks = [];
  const robots = data.robots;
  const bots = data.bots;
  const llms = data.llms;
  const schema = data.schema;
  const page = data.page;

  /* ---- 1. crawler access (25) ---- */
  checks.push(
    check('robots-reachable', 'crawl', 'robots.txt reachable', robots.ok ? 2 : 0, 2,
      robots.ok ? 'pass' : 'fail',
      robots.ok ? `HTTP ${robots.status}, ${robots.bytes} bytes` : robots.error ? `Fetch failed: ${robots.error}` : `HTTP ${robots.status}${robots.status === 403 ? ' (refused by bot protection)' : ''}`,
      'Serve a robots.txt at the domain root (HTTP 200, text/plain). A 403 is usually a CDN/WAF rule, not a missing file.')
  );
  for (const bot of AI_BOTS) {
    const acc = bots[bot.key];
    // Access is permitted by default; a missing rule is a weaker signal, not a block.
    const earned = acc.state === 'allowed' ? bot.points : acc.state === 'unmentioned' ? Math.round(bot.points * 0.75) : 0;
    checks.push(
      check(`bot-${bot.key}`, 'crawl', `${bot.label}`, earned, bot.points,
        acc.state === 'allowed' ? 'pass' : acc.state === 'blocked' ? 'fail' : 'warn',
        acc.state === 'blocked'
          ? `Blocked by Disallow: ${acc.rule}`
          : acc.state === 'allowed'
            ? `Allowed by rule: ${acc.rule}`
            : acc.state === 'unknown'
              ? `robots.txt returned HTTP ${robots.status} — rules could not be read`
              : 'No rule found (defaults to allowed, but not declared)',
        acc.state === 'blocked'
          ? `Remove or narrow the Disallow rule for ${botToken(bot.key)}. If training use is the concern, allow ${botToken(bot.key)} but block training-only agents you do not want.`
          : `Declare ${botToken(bot.key)} explicitly with User-agent + Allow: / so the access survives future template rewrites.`)
    );
  }
  checks.push(
    check('sitemap-declared', 'crawl', 'Sitemap declared in robots.txt', robots.sitemaps && robots.sitemaps.length ? 2 : 0, 2,
      robots.sitemaps && robots.sitemaps.length ? 'pass' : 'fail',
      robots.sitemaps && robots.sitemaps.length ? robots.sitemaps.join(', ') : 'No Sitemap: line',
      'Add `Sitemap: https://yourdomain.com/sitemap.xml` to robots.txt.')
  );

  /* ---- 2. llms.txt (10) ---- */
  checks.push(
    check('llms-exists', 'llms', 'llms.txt published at /llms.txt', llms.present ? 6 : 0, 6,
      llms.present ? 'pass' : 'fail',
      llms.present ? `HTTP 200, ${llms.bytes} bytes` : (llms.error || 'HTTP 404 / not found'),
      'Publish /llms.txt: a Markdown summary of who you are, what you sell, and the 10–20 URLs an AI should cite.')
  );
  checks.push(
    check('llms-structured', 'llms', 'llms.txt has a title, sections and links', llms.hasTitle && llms.links >= 3 && llms.sections >= 1 ? 4 : 0, 4,
      llms.present ? (llms.hasTitle && llms.links >= 3 && llms.sections >= 1 ? 'pass' : 'warn') : 'fail',
      llms.present ? `title ${llms.hasTitle ? 'yes' : 'no'} · sections ${llms.sections} · links ${llms.links}` : 'File missing, so structure cannot be scored',
      'Use `# Brand`, one-sentence description, then `## Key pages` with Markdown links and one-line descriptions.')
  );

  /* ---- 3. schema (20) ---- */
  checks.push(
    check('jsonld-valid', 'schema', 'JSON-LD present and parseable', schema.nodes > 0 ? 5 : 0, 5,
      schema.nodes > 0 ? 'pass' : schema.invalid.length ? 'fail' : 'fail',
      schema.nodes > 0 ? `${schema.nodes} node(s), types: ${schema.types.slice(0, 8).join(', ') || 'none'}` : schema.invalid.length ? `${schema.invalid.length} block(s) failed to parse` : 'No application/ld+json block',
      'Add at least one `application/ld+json` block describing the organisation and the page.')
  );
  checks.push(
    check('schema-org', 'schema', 'Organization / LocalBusiness with name + url', schema.orgComplete ? 5 : 0, 5,
      schema.orgComplete ? 'pass' : 'fail',
      schema.org ? `name: ${schema.orgName || 'missing'} · url: ${schema.orgUrl || 'missing'}` : 'No organisation node',
      'Declare Organization or LocalBusiness with name, url, logo and contactPoint; for local businesses add address, geo and openingHours.')
  );
  checks.push(
    check('schema-identity', 'schema', 'Identity links (sameAs / address / logo)', schema.orgIdentity ? 3 : 0, 3,
      schema.orgIdentity ? 'pass' : 'fail',
      schema.orgIdentity ? `${schema.sameAs} sameAs link(s)` : 'No sameAs, logo or address on the organisation node',
      'Add sameAs entries for LinkedIn, Crunchbase, Wikipedia/Wikidata, Google Business Profile.')
  );
  checks.push(
    check('schema-faq', 'schema', 'FAQPage / QAPage markup', schema.faq ? 3 : 0, 3,
      schema.faq ? 'pass' : 'fail',
      schema.faq ? `FAQPage with ${schema.faqQuestions} question(s)` : 'No FAQ markup',
      'Mark up 5–10 real buyer questions with FAQPage (answers must be visible on the page).')
  );
  checks.push(
    check('schema-supporting', 'schema', 'Supporting types (WebSite, Article, Product, Service, Breadcrumb)', schema.supporting.length >= 2 ? 4 : schema.supporting.length === 1 ? 2 : 0, 4,
      schema.supporting.length >= 2 ? 'pass' : schema.supporting.length === 1 ? 'warn' : 'fail',
      schema.supporting.length ? schema.supporting.join(', ') : 'None found',
      'Add WebSite + BreadcrumbList site-wide, and Article/Product/Service on the pages that match.')
  );

  /* ---- 4. entity & meta (20) ---- */
  const titleLen = page.title.length;
  checks.push(
    check('title', 'entity', 'Title tag length and clarity', titleLen >= 15 && titleLen <= 65 ? 4 : titleLen > 0 ? 2 : 0, 4,
      titleLen >= 15 && titleLen <= 65 ? 'pass' : titleLen > 0 ? 'warn' : 'fail',
      titleLen ? `${titleLen} chars: "${truncate(page.title, 90)}"` : 'No title tag',
      'Write a 50–60 character title that names the entity and the offer: "Brand — what you do for whom".')
  );
  const descLen = page.metaDescription.length;
  checks.push(
    check('description', 'entity', 'Meta description', descLen >= 70 && descLen <= 160 ? 3 : descLen > 0 ? 1 : 0, 3,
      descLen >= 70 && descLen <= 160 ? 'pass' : descLen > 0 ? 'warn' : 'fail',
      descLen ? `${descLen} chars` : 'Missing',
      'Write a 120–155 character description that states who you serve, what you sell and where (for local).')
  );
  checks.push(
    check('canonical', 'entity', 'Canonical URL declared', page.canonicalHref ? 2 : 0, 2,
      page.canonicalHref ? 'pass' : 'fail',
      page.canonicalHref || 'No rel=canonical',
      'Add `<link rel="canonical">` pointing at the single preferred URL.')
  );
  const ogOk = page.ogTitle && page.ogDescription;
  checks.push(
    check('open-graph', 'entity', 'Open Graph / social entity cards', ogOk && page.ogImage ? 3 : ogOk ? 2 : 0, 3,
      ogOk && page.ogImage ? 'pass' : ogOk ? 'warn' : 'fail',
      `og:title ${page.ogTitle ? 'yes' : 'no'} · og:description ${page.ogDescription ? 'yes' : 'no'} · og:image ${page.ogImage ? 'yes' : 'no'}`,
      'Add og:title, og:description, og:image and og:site_name so the entity travels intact when quoted.')
  );
  const h1s = page.headings.filter((h) => h.level === 1);
  const h1MatchesTitle = h1s.length === 1 && similarity(h1s[0].text, page.title) > 0.35;
  checks.push(
    check('h1', 'entity', 'One H1 that matches the entity', h1s.length === 1 ? (h1MatchesTitle ? 3 : 2) : h1s.length === 0 ? 0 : 1, 3,
      h1s.length === 1 ? (h1MatchesTitle ? 'pass' : 'warn') : h1s.length === 0 ? 'fail' : 'warn',
      h1s.length ? `${h1s.length} H1: "${truncate(h1s[0].text, 80)}"` : 'No H1',
      'Use exactly one H1 on the page, naming the entity and the service.')
  );
  const brandInTitle = page.ogSiteName ? similarity(page.ogSiteName, page.title) > 0.15 : /[-–|:]\s*\S+$/.test(page.title);
  checks.push(
    check('brand-consistency', 'entity', 'Brand name consistent across signals', brandInTitle ? 2 : 0, 2,
      brandInTitle ? 'pass' : 'warn',
      page.ogSiteName ? `og:site_name "${page.ogSiteName}"` : 'No og:site_name; brand inferred from title suffix only',
      'Use the identical legal/consumer brand name in title, og:site_name, Organization.name and llms.txt.')
  );
  checks.push(
    check('lang', 'entity', 'Page language declared', page.lang ? 1 : 0, 1,
      page.lang ? 'pass' : 'fail',
      page.lang ? `lang="${page.lang}"` : 'No lang attribute',
      'Add `<html lang="en">` (or the correct language).')
  );
  const aboutLink = page.links.some((l) => /^\/?(about|company|team|who-we-are|our-story)/i.test(l.href));
  checks.push(
    check('about-link', 'entity', 'About / team page linked for entity verification', aboutLink ? 2 : 0, 2,
      aboutLink ? 'pass' : 'fail',
      aboutLink ? 'About/team link present in body' : 'No about/team link found in the body',
      'Link an About page with named people, roles and photos; AI systems use it to resolve the entity.')
  );

  /* ---- 5. citation readiness (25) ---- */
  checks.push(
    check('static-content', 'citable', 'Substantive text in the served HTML', page.wordCount >= 800 ? 5 : page.wordCount >= 300 ? 3 : page.wordCount >= 100 ? 1 : 0, 5,
      page.wordCount >= 800 ? 'pass' : page.wordCount >= 300 ? 'warn' : 'fail',
      `${page.wordCount} words in the HTML body (before JavaScript)`,
      'Render the core content server-side: if the text only appears after JavaScript, most AI crawlers never see it.')
  );
  const qHeadings = page.headings.filter((h) => h.level >= 2 && (h.text.includes('?') || QUESTION_RE.test(h.text)));
  checks.push(
    check('question-headings', 'citable', 'Question-shaped headings', qHeadings.length >= 3 ? 4 : qHeadings.length >= 1 ? 2 : 0, 4,
      qHeadings.length >= 3 ? 'pass' : qHeadings.length >= 1 ? 'warn' : 'fail',
      qHeadings.length ? `${qHeadings.length} question heading(s), e.g. "${truncate(qHeadings[0].text, 70)}"` : 'No question headings',
      'Add H2/H3 headings phrased as the questions buyers type, each followed by a 40–80 word direct answer.')
  );
  checks.push(
    check('lists-tables', 'citable', 'Lists or tables for extractable facts', page.lists >= 2 || page.tables >= 1 ? 3 : page.lists === 1 ? 1 : 0, 3,
      page.lists >= 2 || page.tables >= 1 ? 'pass' : page.lists === 1 ? 'warn' : 'fail',
      `${page.lists} list(s), ${page.tables} table(s)`,
      'Add a comparison table (you vs. alternatives) and a pricing/eligibility table; these get quoted verbatim.')
  );
  checks.push(
    check('dates', 'citable', 'Published / updated dates', page.publishDate || page.modifiedDate || page.timeTags.length ? 3 : 0, 3,
      page.publishDate || page.modifiedDate || page.timeTags.length ? 'pass' : 'fail',
      page.modifiedDate || page.publishDate || (page.timeTags[0] ? `time datetime=${page.timeTags[0]}` : 'No dates'),
      'Show "Last updated" with `<time datetime>` and Article.dateModified; AI answers favour fresh, dated sources.')
  );
  checks.push(
    check('author', 'citable', 'Named author or expert attribution', page.authorMeta || schema.types.includes('Person') || /written by|reviewed by|author/i.test(page.bodyText.slice(0, 4000)) ? 3 : 0, 3,
      page.authorMeta || schema.types.includes('Person') ? 'pass' : 'warn',
      page.authorMeta ? `author: ${page.authorMeta}` : schema.types.includes('Person') ? 'Person node in JSON-LD' : 'No author signal',
      'Attach a named author with a role and credentials (Person + sameAs); AI engines weigh attributable expertise.')
  );
  checks.push(
    check('sitemap', 'citable', 'XML sitemap reachable', data.sitemap.ok ? 3 : 0, 3,
      data.sitemap.ok ? 'pass' : 'fail',
      data.sitemap.ok ? `HTTP ${data.sitemap.status}, ${data.sitemap.urlCount} URL(s)` : (data.sitemap.error || `HTTP ${data.sitemap.status}`),
      'Publish /sitemap.xml with lastmod values and keep it under 50k URLs.')
  );
  const firstLen = page.firstParagraph ? page.firstParagraph.split(/\s+/).length : 0;
  checks.push(
    check('answer-first', 'citable', 'Answer-first opening paragraph', firstLen >= 30 && firstLen <= 110 ? 2 : firstLen > 0 ? 1 : 0, 2,
      firstLen >= 30 && firstLen <= 110 ? 'pass' : firstLen > 0 ? 'warn' : 'fail',
      firstLen ? `${firstLen} words in the first paragraph` : 'No paragraph found',
      'Open with a 40–80 word self-contained answer that names the entity, the service and the place.')
  );
  const internalLinks = page.links.filter((l) => l.href.startsWith('/') || l.href.includes(host)).length;
  checks.push(
    check('internal-links', 'citable', 'Internal links to supporting pages', internalLinks >= 10 ? 2 : internalLinks >= 5 ? 1 : 0, 2,
      internalLinks >= 10 ? 'pass' : internalLinks >= 5 ? 'warn' : 'fail',
      `${internalLinks} internal link(s) in the body`,
      'Link 10+ internal pages (services, pricing, proof, FAQ) so crawlers can assemble a full picture.')
  );

  /* ---- totals ---- */
  if (data.access && data.access.homeBlocked) {
    for (const c of checks) {
      if ((c.category === 'entity' || c.category === 'citable') && c.status !== 'pass') {
        c.points = 0;
        c.status = 'fail';
        c.evidence = `Home page returned HTTP ${data.access.homeStatus}; its content could not be inspected.`;
      }
    }
  }
  const categories = CATEGORIES.map((c) => {
    const items = checks.filter((x) => x.category === c.id);
    const earned = items.reduce((s, x) => s + x.points, 0);
    const max = items.reduce((s, x) => s + x.max, 0);
    return { ...c, earned, max, pct: max ? Math.round((earned / max) * 100) : 0, checks: items.length };
  });
  const total = categories.reduce((s, c) => s + c.earned, 0);
  const maxTotal = categories.reduce((s, c) => s + c.max, 0);

  const grade = total >= 85 ? 'AI-Ready Leader' : total >= 70 ? 'Strong Foundation' : total >= 50 ? 'Crawlable, Not Citable' : total >= 30 ? 'Weak Signals' : 'Invisible to AI';

  const fixes = checks
    .filter((c) => c.points < c.max)
    .map((c) => ({ ...c, gap: c.max - c.points }))
    .sort((a, b) => b.gap - a.gap || b.max - a.max)
    .slice(0, 10);

  return { total, maxTotal, grade, categories, checks, fixes, roadmap: buildRoadmap(checks) };
}

function botToken(key) {
  const map = {
    gptbot: 'GPTBot',
    claudebot: 'ClaudeBot',
    perplexitybot: 'PerplexityBot',
    'google-extended': 'Google-Extended',
    'oai-searchbot': 'OAI-SearchBot',
    ccbot: 'CCBot',
    bingbot: 'Bingbot',
  };
  return map[key] || key;
}

function truncate(s, n) {
  s = String(s || '');
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function similarity(a, b) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 2);
  const A = new Set(norm(a));
  const B = new Set(norm(b));
  if (!A.size || !B.size) return 0;
  let common = 0;
  for (const w of A) if (B.has(w)) common++;
  return common / Math.min(A.size, B.size);
}

export function buildRoadmap(checks) {
  const byId = Object.fromEntries(checks.map((c) => [c.id, c]));
  const phase = (title, timeframe, ids, outcome) => ({
    title,
    timeframe,
    actions: ids.map((id) => byId[id]).filter(Boolean).map((c) => ({ label: c.label, fix: c.fix, gap: c.max - c.points })),
    outcome,
  });
  const phase1 = ['robots-reachable', 'sitemap-declared', 'llms-exists', 'llms-structured', 'jsonld-valid', 'schema-org', 'sitemap'];
  const blockedIds = checks.filter((c) => c.category === 'crawl' && c.status === 'fail').map((c) => c.id);
  const p1ids = [...new Set([...blockedIds, ...phase1])].filter((id) => byId[id] && byId[id].points < byId[id].max);
  const p2ids = ['schema-identity', 'schema-faq', 'schema-supporting', 'title', 'description', 'canonical', 'open-graph', 'h1', 'brand-consistency', 'about-link', 'lang', 'static-content', 'question-headings', 'answer-first'];
  const p3ids = ['lists-tables', 'dates', 'author', 'internal-links'];
  return [
    phase('Phase 1 — Unblock and declare', 'Days 1–14', p1ids,
      'Every major AI crawler can fetch the site, and the site states who it is in machine-readable form.'),
    phase('Phase 2 — Become quotable', 'Days 15–45', p2ids.filter((id) => byId[id] && byId[id].points < byId[id].max),
      'Entity, schema and page structure match the questions buyers ask, so answers can be lifted verbatim.'),
    phase('Phase 3 — Prove and maintain', 'Days 46–90', p3ids.filter((id) => byId[id] && byId[id].points < byId[id].max),
      'Evidence blocks, dates and authorship make the page the safest source to cite; re-audit monthly.'),
  ];
}

/* ------------------------------------------------------------------ */
/* runner                                                             */
/* ------------------------------------------------------------------ */

async function fetchSitemap(origin, declared = []) {
  const candidates = [origin + '/sitemap.xml', ...declared.filter(Boolean)];
  const seen = new Set();
  for (const url of candidates) {
    if (seen.has(url)) continue;
    seen.add(url);
    const r = await fetchResource(url, { accept: 'application/xml,text/xml,*/*' });
    const urlCount = r.ok ? (r.body.match(/<loc>/gi) || []).length : 0;
    if (r.ok) return { ...r, url: url, urlCount };
    if (candidates.indexOf(url) === candidates.length - 1) return { ...r, url: url, urlCount: 0 };
  }
  return { ok: false, status: 0, url: origin + '/sitemap.xml', urlCount: 0, body: '' };
}

export async function runAudit(input, opts = {}) {
  const target = normalizeTarget(input);
  const start = Date.now();

  const robots = await fetchResource(target.origin + '/robots.txt', { accept: 'text/plain,*/*' });
  const isHtml = (r) => /html/i.test(r.contentType || '') || /^\s*<(!doctype|html|head)/i.test((r.body || '').slice(0, 200));
  if (!robots.ok || isHtml(robots)) {
    robots.ok = false;
    if (!robots.status) robots.status = 0;
    if (isHtml(robots) && robots.status === 200) {
      robots.status = 200;
      robots.soft404 = true;
    }
  }
  const robotsGroups = robots.ok ? parseRobots(robots.body) : [];

  const [llmsRes, llmsFullRes, home, sitemap] = await Promise.all([
    fetchResource(target.origin + '/llms.txt', { accept: 'text/plain,*/*' }),
    fetchResource(target.origin + '/llms-full.txt', { accept: 'text/plain,*/*' }),
    fetchResource(target.url, { accept: 'text/html,application/xhtml+xml' }),
    fetchSitemap(target.origin, robotsGroups.sitemaps || []),
  ]);

  if (!home.ok && home.status === 0) {
    throw new Error(`Could not reach ${target.host}: ${home.error}`);
  }
  const bots = {};
  for (const bot of AI_BOTS) bots[bot.key] = robots.ok ? botAccess(robotsGroups, bot.key) : { state: 'unmentioned', rule: null };

  const page = parseHtml(home.body);
  const schema = analyzeJsonLd(page.jsonLdBlocks, target.host);
  const llmsIsHtml = isHtml(llmsRes);
  const llms = analyzeLlmsTxt(llmsRes.ok && !llmsIsHtml ? llmsRes.body : '');
  llms.error = llmsRes.ok ? (llmsIsHtml ? 'Returns an HTML page (soft 404), not a text file' : '') : `HTTP ${llmsRes.status || 0}`;
  llms.fullPresent = llmsFullRes.ok && !isHtml(llmsFullRes);
  const sitemapValid = sitemap.ok && !isHtml(sitemap) && (/<urlset|<sitemapindex/i.test(sitemap.body || '') || (sitemap.urlCount || 0) > 0);
  if (!sitemapValid) sitemap.ok = false;

  const data = {
    access: { homeBlocked: home.status >= 400, homeStatus: home.status, robotsUnreadable: !robots.ok && robots.status >= 400 },
    robots: { ...robots, groups: robotsGroups, sitemaps: robotsGroups.sitemaps || [], body: robots.body.slice(0, 20000) },
    bots,
    llms,
    page,
    schema,
    sitemap,
  };
  const score = scoreAudit(data, target.host);

  return {
    target,
    fetchedAt: new Date().toISOString(),
    durationMs: Date.now() - start,
    access: {
      homeBlocked: home.status >= 400,
      homeStatus: home.status,
      robotsUnreadable: !robots.ok && robots.status >= 400,
    },
    http: { home: { status: home.status, ms: home.ms, bytes: home.bytes, finalUrl: home.finalUrl }, robots: robots.status, llms: llmsRes.status },
    data,
    score,
    methodology: {
      version: '1.0',
      note: 'Technical AI-readiness only. This audit fetches public files and the home page HTML exactly as an AI crawler would, from a datacenter IP, with a declared user agent. It does not query OpenAI, Google, Anthropic or Perplexity models and makes no claim about rankings, traffic or citations.',
      weights: CATEGORIES.map((c) => ({ label: c.label, max: c.max })),
    },
  };
}
