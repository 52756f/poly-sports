#!/usr/bin/env node
// Internet research via Gemini with Google Search grounding. Prints the answer and its web sources.
// Usage: node tools/gemini-research.mjs "<question>" [--model <name>] [--json]
// Key/model from poly-sports/.env: GOOGLE_API_KEY, GOOGLE_MODEL. Never prints the key.
// Note: the question is sent to Google — never put keys, wallet secrets or personal data in it.
// Research only: Gemini never talks to Polymarket (only Claude does — see poly-sports/CLAUDE.md).
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.loadEnvFile(path.join(ROOT, '.env'));

const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const model = opt('--model') || process.env.GOOGLE_MODEL || 'gemini-flash-latest';
const asJson = args.includes('--json') && args.splice(args.indexOf('--json'), 1);
const question = args.join(' ').trim();
if (!question) { console.error('usage: node tools/gemini-research.mjs "<question>" [--model <name>] [--json]'); process.exit(1); }
if (!process.env.GOOGLE_API_KEY) { console.error('GOOGLE_API_KEY missing in poly-sports/.env'); process.exit(1); }

const today = new Date().toISOString().slice(0, 10);
const body = {
  systemInstruction: { parts: [{ text:
    `Today is ${today}. You are a careful research assistant. Search the web, answer concisely and factually, ` +
    `give concrete numbers, dates and names, and say clearly when something is uncertain or sources disagree. ` +
    `Answer in the language of the question.` }] },
  contents: [{ role: 'user', parts: [{ text: question }] }],
  tools: [{ google_search: {} }],
};

const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GOOGLE_API_KEY },
  body: JSON.stringify(body),
  signal: AbortSignal.timeout(120_000),
});
const j = await res.json().catch(() => ({}));
if (!res.ok || j.error) { console.error(`Gemini error ${res.status}: ${j.error?.message ?? res.statusText}`); process.exit(1); }

const cand = j.candidates?.[0] ?? {};
const answer = (cand.content?.parts ?? []).map(p => p.text ?? '').join('').trim();
const meta = cand.groundingMetadata ?? {};
const sources = [];
for (const c of meta.groundingChunks ?? []) if (c.web?.uri && !sources.some(s => s.uri === c.web.uri)) sources.push({ title: c.web.title, uri: c.web.uri });

if (asJson) {
  console.log(JSON.stringify({ model, question, answer, queries: meta.webSearchQueries ?? [], sources }, null, 2));
} else {
  console.log(answer || '(no answer)');
  if (meta.webSearchQueries?.length) console.log(`\nSearches: ${meta.webSearchQueries.join(' | ')}`);
  if (sources.length) console.log('\nSources:\n' + sources.map((s, i) => `[${i + 1}] ${s.title} — ${s.uri}`).join('\n'));
  else console.log('\n(no web sources returned — treat the answer as unverified)');
}
