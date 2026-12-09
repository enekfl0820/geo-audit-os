/**
 * Print-ready HTML report renderer for the GEO Audit Engine.
 * A4, no external assets, prints to PDF from any browser (or weasyprint).
 */

const STATUS_LABEL = { pass: 'PASS', warn: 'PARTIAL', fail: 'FAIL' };

export function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function pctColor(pct) {
  if (pct >= 80) return '#16794f';
  if (pct >= 55) return '#b7791f';
  return '#c0392b';
}

function gauge(total) {
  const r = 74;
  const c = 2 * Math.PI * r;
  const dash = (total / 100) * c;
  const color = total >= 85 ? '#16794f' : total >= 70 ? '#2f6f4f' : total >= 50 ? '#b7791f' : '#c0392b';
  return `<svg class="gauge" viewBox="0 0 200 200" width="200" height="200" role="img" aria-label="Score ${total} out of 100">
    <circle cx="100" cy="100" r="${r}" fill="none" stroke="#e8e4dd" stroke-width="16"/>
    <circle cx="100" cy="100" r="${r}" fill="none" stroke="${color}" stroke-width="16" stroke-linecap="round"
      stroke-dasharray="${dash.toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 100 100)"/>
    <text x="100" y="98" text-anchor="middle" font-size="52" font-weight="800" fill="#1a1815">${total}</text>
    <text x="100" y="124" text-anchor="middle" font-size="13" fill="#6f685f">/ 100</text>
  </svg>`;
}

function statusPill(status) {
  return `<span class="pill ${status}">${STATUS_LABEL[status] || status.toUpperCase()}</span>`;
}

export function renderReportHtml(audit, options = {}) {
  const brand = options.brand || 'GEO Audit OS';
  const accent = options.accent || '#16794f';
  const client = options.client || audit.target.host;
  const date = new Date(audit.fetchedAt).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  const s = audit.score;
  const page = audit.data.page;
  const schema = audit.data.schema;
  const llms = audit.data.llms;
  const bots = audit.data.bots;

  const categoryRows = s.categories
    .map(
      (c) => `<tr>
        <td class="cat-name">${esc(c.label)}</td>
        <td class="cat-bar"><span class="bar"><span style="width:${c.pct}%;background:${pctColor(c.pct)}"></span></span></td>
        <td class="num">${c.earned}<span class="muted">/${c.max}</span></td>
      </tr>`
    )
    .join('');

  const botRows = Object.entries(bots)
    .map(([key, v]) => {
      const label = {
        gptbot: 'GPTBot',
        claudebot: 'ClaudeBot',
        perplexitybot: 'PerplexityBot',
        'google-extended': 'Google-Extended',
        'oai-searchbot': 'OAI-SearchBot',
        ccbot: 'CCBot',
        bingbot: 'Bingbot',
      }[key];
      const state = v.state === 'allowed' ? '<span class="pill pass">ALLOWED</span>' : v.state === 'blocked' ? '<span class="pill fail">BLOCKED</span>' : v.state === 'unknown' ? '<span class="pill fail">UNREADABLE</span>' : '<span class="pill warn">NOT DECLARED</span>';
      return `<tr><td>${esc(label)}</td><td>${state}</td><td class="mono">${esc(v.rule || '—')}</td></tr>`;
    })
    .join('');

  const fixRows = s.fixes
    .slice(0, 6)
    .map(
      (f, i) => `<tr>
        <td class="num">${i + 1}</td>
        <td><strong>${esc(f.label)}</strong><div class="fix">${esc(f.fix)}</div></td>
        <td class="num">+${f.gap}</td>
      </tr>`
    )
    .join('');

  const checkSections = s.categories
    .map((c) => {
      const rows = s.checks
        .filter((x) => x.category === c.id)
        .map(
          (x) => `<tr>
            <td>${esc(x.label)}</td>
            <td>${statusPill(x.status)}</td>
            <td class="num">${x.points}<span class="muted">/${x.max}</span></td>
            <td class="ev">${esc(x.evidence)}</td>
          </tr>`
        )
        .join('');
      return `<section class="block">
        <h3>${esc(c.label)} <span class="muted">${c.earned}/${c.max} points</span></h3>
        <table class="checks">
          <thead><tr><th>Check</th><th>Status</th><th>Points</th><th>What we observed</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </section>`;
    })
    .join('');

  const accessBanner = audit.access && (audit.access.homeBlocked || audit.access.robotsUnreadable)
    ? `<div class="note alert">
        <strong>Fetch blocked by the site (HTTP ${esc(String(audit.access.homeStatus))}).</strong>
        ${audit.access.homeBlocked ? 'The home page refused this crawler, so page-level checks could not read its content — those checks are scored zero with that reason stated. ' : ''}
        ${audit.access.robotsUnreadable ? 'robots.txt also refused this crawler, so crawler rules could not be read. ' : ''}
        A declared, well-behaved crawler being refused at the CDN/WAF layer is itself a finding: check your WAF and CDN logs for the user agents in the crawler table. If AI crawlers receive the same refusal, the site is invisible to them regardless of its content.
      </div>`
    : '';

  const roadmap = s.roadmap
    .map((p) => {
      const items = p.actions.length
        ? `<ol>${p.actions.map((a) => `<li><strong>${esc(a.label)}</strong> — ${esc(a.fix)}</li>`).join('')}</ol>`
        : '<p class="muted">No open items in this phase.</p>';
      return `<div class="phase">
        <div class="phase-head"><span class="phase-tag">${esc(p.timeframe)}</span><h4>${esc(p.title)}</h4></div>
        ${items}
        <p class="outcome"><strong>Done when:</strong> ${esc(p.outcome)}</p>
      </div>`;
    })
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>GEO Audit — ${esc(client)} — ${esc(date)}</title>
<style>
  :root { --accent:${accent}; --ink:#1a1815; --soft:#5f5850; --muted:#8b837a; --line:#e5e0d8; --paper:#ffffff; --wash:#f7f5f1; }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { margin:0; background:var(--wash); color:var(--ink);
    font-family: "Inter", "Helvetica Neue", Arial, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 10.5pt; line-height: 1.55; }
  .page { width: 210mm; min-height: 297mm; margin: 0 auto 14px; background: var(--paper); padding: 18mm 16mm 16mm;
    position: relative; box-shadow: 0 2px 24px rgba(0,0,0,.08); }
  h1,h2,h3,h4 { margin:0; letter-spacing:-.015em; }
  .mono { font-family: "SFMono-Regular", Menlo, Consolas, monospace; font-size: 9pt; }
  .muted { color: var(--muted); font-weight: 400; }
  .cover { display:flex; flex-direction:column; justify-content:space-between; min-height: 261mm; }
  .cover .rule { height:6px; width:64px; background: var(--accent); border-radius:3px; margin-bottom:22px; }
  .cover .kicker { text-transform: uppercase; letter-spacing:.18em; font-size:8.5pt; font-weight:700; color:var(--accent); }
  .cover h1 { font-size:34pt; line-height:1.08; margin:10px 0 14px; }
  .cover .domain { font-size:15pt; font-weight:600; color:var(--soft); }
  .cover .meta { display:flex; gap:26px; flex-wrap:wrap; margin-top:26px; font-size:9pt; color:var(--soft); }
  .cover .meta div span { display:block; color:var(--muted); text-transform:uppercase; letter-spacing:.12em; font-size:7.5pt; margin-bottom:3px; }
  .cover-score { display:flex; align-items:center; gap:28px; margin-top:34px; padding:22px 24px; border:1px solid var(--line); border-radius:16px; background:linear-gradient(180deg,#fff, #fbfaf7); }
  .cover-score .grade { font-size:18pt; font-weight:800; margin-bottom:6px; }
  .cover-score p { margin:0; color:var(--soft); font-size:10pt; max-width: 88mm; }
  .gauge { flex: 0 0 200px; }
  .cover-foot { border-top:1px solid var(--line); padding-top:14px; font-size:8.5pt; color:var(--muted); display:flex; justify-content:space-between; gap:20px; }
  .page h2 { font-size:16pt; margin: 0 0 4px; }
  .page .sub { color: var(--soft); margin: 0 0 18px; font-size:10pt; }
  .eyebrow { text-transform:uppercase; letter-spacing:.16em; font-size:8pt; font-weight:700; color:var(--accent); margin-bottom:6px; }
  .kpis { display:flex; gap:12px; margin: 16px 0 22px; }
  .kpi { flex:1; border:1px solid var(--line); border-radius:12px; padding:12px 14px; background:#fff; }
  .kpi .n { font-size:17pt; font-weight:800; }
  .kpi .l { font-size:8pt; color:var(--muted); text-transform:uppercase; letter-spacing:.1em; }
  table { width:100%; border-collapse:collapse; }
  .cat-table td { padding:8px 0; border-bottom:1px solid var(--line); vertical-align:middle; }
  .cat-name { width:40%; font-weight:600; }
  .cat-bar { width:40%; }
  .bar { display:block; height:8px; border-radius:5px; background:#efece6; overflow:hidden; }
  .bar span { display:block; height:100%; border-radius:5px; }
  td.num, th.num { text-align:right; white-space:nowrap; font-variant-numeric: tabular-nums; }
  .checks th { text-align:left; font-size:8pt; text-transform:uppercase; letter-spacing:.1em; color:var(--muted); border-bottom:1px solid var(--line); padding: 6px 8px 6px 0; }
  .checks td { padding:7px 8px 7px 0; border-bottom:1px solid #f1eee8; vertical-align:top; font-size:9.5pt; }
  .checks tr td:first-child { width:28%; font-weight:600; }
  .checks tr, .list-table tr, .cat-table tr { break-inside: avoid; }
  .checks .ev { color:var(--soft); font-size:9pt; }
  .pill { display:inline-block; font-size:7.5pt; font-weight:800; letter-spacing:.08em; padding:2px 7px; border-radius:20px; }
  .pill.pass { background:#e7f3ec; color:#16794f; }
  .pill.warn { background:#fbf1dc; color:#96610f; }
  .pill.fail { background:#fbe9e7; color:#b03a2e; }
  .block { margin-bottom: 20px; break-inside: avoid; }
  .block h3 { font-size:11.5pt; margin-bottom:6px; display:flex; justify-content:space-between; align-items:baseline; }
  .fix { color:var(--soft); font-size:9pt; margin-top:2px; }
  .phase { border-left:3px solid var(--accent); padding: 2px 0 2px 14px; margin-bottom:16px; break-inside: avoid; }
  .phase-head { display:flex; align-items:center; gap:10px; margin-bottom:4px; }
  .phase-tag { font-size:7.5pt; font-weight:800; letter-spacing:.1em; background:var(--wash); color:var(--soft); padding:2px 8px; border-radius:20px; }
  .phase h4 { font-size:11.5pt; }
  .phase ol { margin:6px 0 6px 16px; padding:0; font-size:9.5pt; color:var(--soft); }
  .phase li { margin-bottom:4px; }
  .outcome { font-size:9pt; color:var(--soft); margin:4px 0 0; }
  .note { background:var(--wash); border:1px solid var(--line); border-radius:10px; padding:12px 14px; font-size:9pt; color:var(--soft); }
  .note strong { color: var(--ink); }
  .note.alert { background:#fdf3f1; border-color:#f0cfc9; }
  .two { display:flex; gap:18px; }
  .two > div { flex:1; }
  .list-table td { padding:5px 8px 5px 0; border-bottom:1px solid #f1eee8; font-size:9pt; vertical-align:top; }
  .list-table td:first-child { width:34%; font-weight:600; }
  .footer-note { position:absolute; bottom:10mm; left:16mm; right:16mm; display:flex; justify-content:space-between; font-size:7.5pt; color:var(--muted); border-top:1px solid var(--line); padding-top:6px; }
  @page { size: A4; margin: 0; }
  @media print {
    body { background:#fff; }
    .page { box-shadow:none; margin:0; width:auto; min-height:auto; page-break-after: always; position: relative; }
    .page:last-child { page-break-after: auto; }
    .footer-note { position: absolute; bottom: 0; left: 16mm; right: 16mm; }
  }
</style>
</head>
<body>

<!-- COVER -->
<div class="page">
  <div class="cover">
    <div>
      <div class="rule"></div>
      <div class="kicker">AI Visibility / GEO Audit</div>
      <h1>Can AI answer engines<br>see, parse and cite this site?</h1>
      <div class="domain">${esc(client)}</div>
      <div class="meta">
        <div><span>Audit date</span>${esc(date)}</div>
        <div><span>Scope</span>Home page + robots.txt, llms.txt, sitemap.xml, JSON-LD</div>
        <div><span>Method</span>Live fetch, ${audit.data.page.wordCount} words parsed</div>
        <div><span>Prepared by</span>${esc(brand)}</div>
      </div>
      <div class="cover-score">
        ${gauge(s.total)}
        <div>
          <div class="grade">${esc(s.grade)}</div>
          <p>${s.total} of ${s.maxTotal} technical points. This score measures whether an AI crawler can reach the page and whether the content is shaped so a model can quote it. It is not a ranking, traffic or citation count.</p>
        </div>
      </div>
    </div>
    <div class="cover-foot">
      <span>${esc(brand)} · Technical AI-visibility audit v${esc(audit.methodology.version)}</span>
      <span>Confidential — prepared for ${esc(client)}</span>
    </div>
  </div>
</div>

<!-- EXECUTIVE SUMMARY -->
<div class="page">
  <div class="eyebrow">01 · Executive summary</div>
  <h2>${esc(s.grade)}</h2>
  <p class="sub">Where the ${s.maxTotal} points went, and what is worth fixing first.</p>
  ${accessBanner}

  <table class="cat-table">${categoryRows}</table>

  <div class="kpis">
    <div class="kpi"><div class="n">${s.checks.filter((c) => c.status === 'pass').length}</div><div class="l">Checks passed</div></div>
    <div class="kpi"><div class="n">${s.checks.filter((c) => c.status === 'warn').length}</div><div class="l">Partial</div></div>
    <div class="kpi"><div class="n">${s.checks.filter((c) => c.status === 'fail').length}</div><div class="l">Failed</div></div>
    <div class="kpi"><div class="n">${s.checks.reduce((a, c) => a + (c.max - c.points), 0)}</div><div class="l">Points on the table</div></div>
  </div>

  <h3 style="font-size:12pt;margin:6px 0 10px">Highest-impact fixes</h3>
  <table class="checks">
    <thead><tr><th>#</th><th>Fix</th><th class="num">Points</th></tr></thead>
    <tbody>${fixRows}</tbody>
  </table>

  <div class="note" style="margin-top:18px">
    <strong>How to read this report.</strong> Every line is an observation from a live fetch on ${esc(date)}.
    A failed check is not a penalty from an AI provider; it is a missing signal that the site can add.
    AI crawler access is read from the robots.txt rules that cover the home page.
  </div>
  <div class="footer-note"><span>${esc(brand)}</span><span>${esc(client)} · ${esc(date)}</span></div>
</div>

<!-- CRAWLER ACCESS -->
<div class="page">
  <div class="eyebrow">02 · Access</div>
  <h2>AI crawler access</h2>
  <p class="sub">What robots.txt tells each AI crawler, as fetched from <span class="mono">${esc(audit.target.origin)}/robots.txt</span> (HTTP ${esc(String(audit.data.robots.status))}).</p>
  <table class="list-table">
    <thead><tr><th>Crawler</th><th>Verdict</th><th>Matching rule</th></tr></thead>
    <tbody>${botRows}</tbody>
  </table>
  <p class="note" style="margin-top:16px">
    <strong>Why it matters.</strong> A blocked crawler cannot include the site in its index at all; an undeclared one
    relies on the wildcard rule, which any future robots.txt rewrite can silently change. Being allowed is not a promise
    of citations, but being blocked is a guarantee of none from that crawler.
  </p>

  <div class="two" style="margin-top:22px">
    <div>
      <h3 style="font-size:11.5pt;margin-bottom:6px">llms.txt</h3>
      <table class="list-table">
        <tr><td>/llms.txt</td><td>${llms.present ? '<span class="pill pass">FOUND</span>' : '<span class="pill fail">MISSING</span>'}</td></tr>
        <tr><td>/llms-full.txt</td><td>${llms.fullPresent ? '<span class="pill pass">FOUND</span>' : '<span class="pill warn">MISSING</span>'}</td></tr>
        <tr><td>Structure</td><td>${llms.present ? `${llms.sections} section(s), ${llms.links} link(s)` : '—'}</td></tr>
      </table>
    </div>
    <div>
      <h3 style="font-size:11.5pt;margin-bottom:6px">Machine-readable identity</h3>
      <table class="list-table">
        <tr><td>JSON-LD nodes</td><td>${schema.nodes}${schema.invalid.length ? ` · ${schema.invalid.length} invalid` : ''}</td></tr>
        <tr><td>Organisation</td><td>${schema.orgName ? esc(schema.orgName) : 'not declared'}</td></tr>
        <tr><td>Types</td><td>${schema.types.length ? esc(schema.types.slice(0, 8).join(', ')) : 'none'}</td></tr>
        <tr><td>FAQ markup</td><td>${schema.faq ? `${schema.faqQuestions} question(s)` : 'none'}</td></tr>
      </table>
    </div>
  </div>
  <div class="footer-note"><span>${esc(brand)}</span><span>${esc(client)} · ${esc(date)}</span></div>
</div>

<!-- FINDINGS -->
<div class="page">
  <div class="eyebrow">03 · Findings</div>
  <h2>All ${s.checks.length} checks</h2>
  <p class="sub">Status, earned points, and the exact observation behind each score.</p>
  ${checkSections}
  <div class="footer-note"><span>${esc(brand)}</span><span>${esc(client)} · ${esc(date)}</span></div>
</div>

<!-- ROADMAP -->
<div class="page">
  <div class="eyebrow">04 · Plan</div>
  <h2>90-day improvement roadmap</h2>
  <p class="sub">Ordered by what unblocks the most points first. Re-audit after each phase.</p>
  ${roadmap}
  <div class="note" style="margin-top:8px">
    <strong>Measurement.</strong> Re-run this audit after each phase. A phase is complete when its checks read PASS
    on the live site, not when the change is merged.
  </div>
  <div class="footer-note"><span>${esc(brand)}</span><span>${esc(client)} · ${esc(date)}</span></div>
</div>

<!-- METHOD -->
<div class="page">
  <div class="eyebrow">05 · Method & limits</div>
  <h2>What was measured, and what was not</h2>
  <p class="sub">Published so the numbers can be checked and reproduced.</p>

  <table class="list-table">
    <tr><td>Fetched</td><td class="mono">${esc(audit.target.origin)}/robots.txt · /llms.txt · /llms-full.txt · /sitemap.xml · ${esc(audit.target.url)}</td></tr>
    <tr><td>Fetch time</td><td>${esc(new Date(audit.fetchedAt).toISOString())} (${audit.durationMs} ms)</td></tr>
    <tr><td>User agent</td><td class="mono">GEOScan/1.0 (+https://review-reply-studio-liard.vercel.app/geo-check.html)</td></tr>
    <tr><td>Home page status</td><td>HTTP ${esc(String(audit.http.home.status))} · ${audit.http.home.bytes.toLocaleString('en-US')} bytes · final URL ${esc(audit.http.home.finalUrl)}</td></tr>
    <tr><td>Scoring</td><td>${esc(audit.methodology.weights.map((w) => `${w.label} ${w.max}`).join(' · '))} = ${s.maxTotal}</td></tr>
  </table>

  <h3 style="font-size:11.5pt;margin:20px 0 8px">Limits — read before sending this to a client</h3>
  <ul style="margin:0 0 0 16px;padding:0;color:var(--soft);font-size:9.5pt">
    <li>This is a <strong>technical readiness audit</strong>. It does not call ChatGPT, Gemini, Perplexity or Claude, and it makes no claim about whether the brand is mentioned or cited today.</li>
    <li>The home page is a sample of the site, not the whole site. Deep pages can score differently; batch mode audits a list of URLs.</li>
    <li>robots.txt is read as published. Some providers fetch with different user agents, and CDN bot protection (Cloudflare, Akamai) can block crawlers regardless of robots.txt — check the CDN logs for 403s to the user agents above.</li>
    <li>JavaScript-rendered text is invisible to most AI crawlers; a high word count here means the text is in the served HTML.</li>
    <li>Points are weighted by impact on AI retrieval, not by implementation effort.</li>
  </ul>

  <div class="note" style="margin-top:18px">
    <strong>Reproduce it.</strong> Run <span class="mono">node engine/cli.mjs ${esc(audit.target.host)} --pdf</span>
    from the GEO Audit OS package, or the free checker at <span class="mono">https://review-reply-studio-liard.vercel.app/geo-check.html</span>.
  </div>
  <div class="footer-note"><span>${esc(brand)} · GEO Audit OS v1.0</span><span>${esc(client)} · ${esc(date)}</span></div>
</div>

</body>
</html>`;
}
