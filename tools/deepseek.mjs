#!/usr/bin/env node
// Worker tool: send a programming task or an audit request plus selected files to DeepSeek, print the answer.
// Usage: node tools/deepseek.mjs [--mode code|audit|ask] [--model <name>] [--max-tokens N] [--file <path>]... "<task>"
//   --mode code  (default) → answer with the full new content of each changed file in ```path blocks + short notes
//   --mode audit           → findings list: severity, file:line, problem, concrete fix
//   --mode ask             → free answer
// Key/model from poly-sports/.env: DEEPSEEK_API_KEY, DEEPSEEK_MODEL. Never prints the key.
// Safety: files and task text go to DeepSeek (external). Refuses .env*/key files and anything that contains
// a secret value from poly-sports/.env or .env.trading. DeepSeek never talks to Polymarket (only Claude does).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
try { process.loadEnvFile(path.join(ROOT, '.env')); }
catch (e) { console.error(`cannot load poly-sports/.env: ${e.message}`); process.exit(1); }

const args = process.argv.slice(2);
const files = [];
let mode = 'code', model = process.env.DEEPSEEK_MODEL || 'deepseek-v4-pro', maxTokens = 32000;
const rest = [];
const die = msg => { console.error(msg); process.exit(1); };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const val = () => { const v = args[++i]; if (v === undefined || v.startsWith('--')) die(`${a} needs a value`); return v; };
  if (a === '--file' || a === '-f') files.push(val());
  else if (a === '--mode') mode = val();
  else if (a === '--model') model = val();
  else if (a === '--max-tokens') { maxTokens = Number(val()); if (!Number.isInteger(maxTokens) || maxTokens <= 0) die('--max-tokens must be a positive integer'); }
  else rest.push(a);
}
const task = rest.join(' ').trim();
if (!task) die('usage: node tools/deepseek.mjs [--mode code|audit|ask] [--file <path>]... "<task>"');
if (!['code', 'audit', 'ask'].includes(mode)) die(`unknown --mode ${mode}`);
if (!process.env.DEEPSEEK_API_KEY) die('DEEPSEEK_API_KEY missing in poly-sports/.env');

// ── Secret guard ──────────────────────────────────────────────────────────────
// Collect secret values (not names) from both env files; never print them.
function envValues(file, all = false) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n')
      .map(l => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/)).filter(Boolean)
      .filter(([, k]) => all || /KEY|SECRET|PASS|TOKEN|PRIVATE|DATABASE_URL|SMTP_USER/.test(k))
      .map(([, , v]) => v.trim().replace(/^['"]|['"]$/g, '')).filter(v => v.length >= 8);
  } catch { return []; }
}
const SECRETS = [...envValues(path.join(ROOT, '.env')), ...envValues(path.join(ROOT, '.env.trading'), true)];
const BLOCKED_NAME = /(^|\/)\.env($|\.)|\.pem$|\.key$|id_(rsa|ed25519|ecdsa)|credentials|secret/i;
const PRIVKEY_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b0x[0-9a-fA-F]{64}\b/;
function guard(label, text) {
  if (SECRETS.some(s => text.includes(s))) die(`refused: ${label} contains a secret value from .env/.env.trading`);
  if (PRIVKEY_RE.test(text)) die(`refused: ${label} looks like it contains a private key`);
}
guard('task', task);

const parts = [];
for (const f of files) {
  const abs = path.resolve(f);
  let real;
  try { real = fs.realpathSync(abs); } catch (e) { die(`cannot read ${f}: ${e.message}`); }
  if (BLOCKED_NAME.test(abs) || BLOCKED_NAME.test(real)) die(`refused: ${f} is a secrets/env file`);
  const st = fs.statSync(real);
  if (!st.isFile()) die(`refused: ${f} is not a regular file`);
  if (st.size > 400_000) die(`refused: ${f} is larger than 400 KB`);
  let text;
  try { text = fs.readFileSync(real, 'utf8'); } catch (e) { die(`cannot read ${f}: ${e.message}`); }
  guard(f, text);
  const numbered = text.split('\n').map((l, i) => `${String(i + 1).padStart(5)}| ${l}`).join('\n');
  parts.push(`=== FILE ${abs} (${text.split('\n').length} lines, shown with line numbers) ===\n${numbered}`);
}

const SYSTEM = {
  code: 'You are a careful senior engineer. Solve the task with minimal, focused changes in the existing style. ' +
    'For every file you change, output its COMPLETE new content in a fenced block whose info string is the absolute path ' +
    '(```/abs/path/file.mjs). Do not include line numbers in the code. Do not touch files you were not given unless you must ' +
    'create a new one. After the code, list in 3–8 bullets what you changed and anything the caller must check or test.',
  audit: 'You are a strict code auditor. Find real bugs, security problems, race conditions, resource leaks, wrong error ' +
    'handling and logic errors. For each finding give: severity (high/medium/low), file:line, the problem, a concrete failure ' +
    'scenario and a concrete fix. No style nitpicks. Say explicitly if you are unsure. If nothing serious is found, say so.',
  ask: 'You are a precise senior engineer. Answer concisely and concretely.',
}[mode];

const body = {
  model,
  max_tokens: maxTokens,
  messages: [
    { role: 'system', content: SYSTEM + (mode === 'ask' ? '' : ' Do not add code that calls Polymarket APIs, places orders or handles private keys.') },
    { role: 'user', content: [task, ...parts].join('\n\n') },
  ],
};

const t0 = Date.now();
let res;
try {
  res = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(900_000),
  });
} catch (e) { die(`DeepSeek request failed: ${e.name === 'TimeoutError' ? 'timeout after 15 min' : e.message}`); }
const j = await res.json().catch(() => ({}));
if (!res.ok || j.error) die(`DeepSeek error ${res.status}: ${j.error?.message ?? res.statusText}`);

const msg = j.choices?.[0]?.message ?? {};
console.log(msg.content ?? '(empty answer)');
const u = j.usage ?? {};
console.error(`\n[deepseek ${model} · ${mode} · ${files.length} file(s) · ${((Date.now() - t0) / 1000).toFixed(0)} s · ` +
  `tokens in ${u.prompt_tokens ?? '?'} / out ${u.completion_tokens ?? '?'} · finish ${j.choices?.[0]?.finish_reason ?? '?'}]`);
