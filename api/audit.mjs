import { runAudit } from '../lib/audit.mjs';
import { renderReportHtml } from '../lib/report.mjs';

/**
 * GET /api/audit?domain=example.com
 * Runs the same engine the paid OS ships with and returns
 * { ok, domain, score, reportHtml }.
 *
 * Guards: 25 audits/hour per IP, 10-minute in-memory cache per domain,
 * private-network targets refused.
 */

const HITS = new Map();
const CACHE = new Map();
const WINDOW_MS = 60 * 60 * 1000;
const LIMIT = 25;
const TTL_MS = 10 * 60 * 1000;

function rateLimited(ip) {
  const now = Date.now();
  const row = HITS.get(ip) || { count: 0, reset: now + WINDOW_MS };
  if (now > row.reset) {
    row.count = 0;
    row.reset = now + WINDOW_MS;
  }
  row.count += 1;
  HITS.set(ip, row);
  return row.count > LIMIT;
}

function isPrivateTarget(host) {
  // Strip an explicit port and IPv6 brackets so "localhost:3000" or
  // "169.254.169.254:80" cannot slip past the checks below.
  const h = String(host || '')
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/^\[(.+)\]$/, '$1')
    .replace(/:\d+$/, '');
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  const ip = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ip) {
    const [a, b] = [Number(ip[1]), Number(ip[2])];
    return (
      a === 10 ||
      a === 127 ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 169 && b === 254) ||
      a === 0
    );
  }
  if (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return true;
  return false;
}

function normalizeDomainParam(raw) {
  const value = String(raw || '').trim();
  const cleaned = value.replace(/^https?:\/\//i, '').split('/')[0].toLowerCase();
  return cleaned;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'Use GET.' });

  const raw = req.query?.domain || req.query?.url || '';
  const host = normalizeDomainParam(raw);
  if (!host) return res.status(400).json({ ok: false, error: 'Enter a domain, for example stripe.com' });
  if (isPrivateTarget(host)) return res.status(400).json({ ok: false, error: 'That address is not a public website.' });

  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
  if (rateLimited(ip)) {
    return res.status(429).json({ ok: false, error: 'Too many audits from this connection. Try again in an hour, or run the OS locally.' });
  }

  const cached = CACHE.get(host);
  if (cached && Date.now() - cached.at < TTL_MS) {
    return res.status(200).json({ ...cached.payload, cached: true });
  }

  try {
    const audit = await runAudit(host);
    const reportHtml = renderReportHtml(audit, { brand: 'GEO Audit OS', accent: '#16794f' });
    const payload = {
      ok: true,
      domain: audit.target.host,
      auditedUrl: audit.target.url,
      fetchedAt: audit.fetchedAt,
      score: audit.score.total,
      grade: audit.score.grade,
      categories: audit.score.categories.map((c) => ({ label: c.label, earned: c.earned, max: c.max, pct: c.pct })),
      fixes: audit.score.fixes.slice(0, 6).map((f) => ({ label: f.label, gap: f.gap, fix: f.fix })),
      checks: {
        total: audit.score.checks.length,
        pass: audit.score.checks.filter((c) => c.status === 'pass').length,
        warn: audit.score.checks.filter((c) => c.status === 'warn').length,
        fail: audit.score.checks.filter((c) => c.status === 'fail').length,
      },
      reportHtml,
    };
    CACHE.set(host, { at: Date.now(), payload });
    if (CACHE.size > 200) CACHE.delete(CACHE.keys().next().value);
    return res.status(200).json(payload);
  } catch (err) {
    return res.status(502).json({ ok: false, error: err.message || 'The audit could not reach that site.' });
  }
}
