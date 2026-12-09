# GEO Audit OS — free AI visibility checker

A live technical AI-visibility (GEO) audit you can run on any domain.
This repository is the free checker that demos the engine shipped in **GEO Audit OS**:
<https://tkekr.gumroad.com/l/geo-audit-os>

- **Live page:** https://review-reply-studio-liard.vercel.app/geo-check.html
- **API:** `GET https://review-reply-studio-liard.vercel.app/api/geo-audit?domain=example.com`

## What it measures

32 checks, 100 points, every point tied to an observation from a live fetch:

| Category | Points | What it answers |
|---|---|---|
| AI crawler access | 25 | Are GPTBot, ClaudeBot, PerplexityBot, Google-Extended, OAI-SearchBot, CCBot and Bingbot allowed by robots.txt? |
| llms.txt | 10 | Is there a `/llms.txt` with a title, sections and links? |
| Structured data | 20 | Parseable JSON-LD, Organization/LocalBusiness identity, FAQ markup |
| Entity & meta clarity | 20 | Title, description, canonical, Open Graph, H1, brand consistency |
| Citation readiness | 25 | Server-rendered text, question headings, tables, dates, authorship, internal links |

## What it does not do

It does not query ChatGPT, Gemini, Perplexity or Claude, and it makes no claim about
rankings, traffic or citations. Engine-level visibility needs API keys — the batch module
in the paid OS does that, with your keys.

## Run locally

```bash
npm i -g vercel
vercel dev
# open http://localhost:3000
```

The engine lives in `lib/` (generated from the paid package — do not edit here).

MIT licensed for the checker code. The audit engine and report templates are part of
GEO Audit OS.
