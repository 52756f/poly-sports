// Plain-text mail via SMTP with the system curl (no npm mail package; user 2026-12-06: "für simple Mails ein Systemtool").
// Settings in poly-sports/.env: SMTP_HOST, SMTP_PORT (587 STARTTLS / 465 SSL), SMTP_USER, SMTP_PASS; optional MAIL_TO
// (default: SMTP_USER), MAIL_FROM. .env is re-read on every call so new settings work without restarting the worker.
// The password never appears on the command line (ps) or on disk: it is handed to curl in the child's environment only
// (curl --variable %SMTP_USER/%SMTP_PASS + --expand-user, curl ≥ 8.3).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';

const ENV = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), '.env');

export function mailConfig() {
  // process.loadEnvFile never overwrites existing variables → parse and assign, so changed values apply too.
  try { Object.assign(process.env, parseEnv(fs.readFileSync(ENV, 'utf8'))); } catch { /* keep current env */ }
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_TO, MAIL_FROM } = process.env;
  // Recipient defaults to the SMTP login (user decision 2026-12-04).
  const missing = ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS'].filter(k => !process.env[k]);
  return { ok: !missing.length, missing, host: SMTP_HOST, port: Number(SMTP_PORT || 587), user: SMTP_USER, pass: SMTP_PASS,
    to: MAIL_TO || SMTP_USER, from: MAIL_FROM || SMTP_USER };
}

const oneLine = s => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();          // no header injection
const encWord = s => /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;

// RFC 5322 message: UTF-8 text, base64 body (no 8-bit or line-length issues), CRLF line ends.
export function buildMessage({ from, to, subject, text }) {
  const domain = String(from).split('@')[1] || 'localhost';
  const body = Buffer.from(String(text ?? ''), 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  return [
    `From: poly-sports <${from}>`, `To: <${to}>`, `Subject: ${encWord(oneLine(subject))}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`, `Message-ID: <${crypto.randomUUID()}@${domain}>`,
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', body, '',
  ].join('\r\n');
}

export async function sendMail({ subject, text }) {
  const c = mailConfig();
  if (!c.ok) throw new Error(`SMTP-Einstellungen fehlen in .env: ${c.missing.join(', ')}`);
  const from = oneLine(c.from), to = oneLine(c.to);
  const url = c.port === 465 ? `smtps://${c.host}:465` : `smtp://${c.host}:${c.port}`;
  const msg = buildMessage({ from, to, subject, text });
  const args = ['--silent', '--show-error', '--max-time', '60', '--ssl-reqd', '--url', url,
    '--mail-from', from, '--mail-rcpt', to, '--upload-file', '-',
    '--variable', '%SMTP_USER', '--variable', '%SMTP_PASS', '--expand-user', '{{SMTP_USER}}:{{SMTP_PASS}}'];
  await new Promise((resolve, reject) => {
    const p = spawn('curl', args, { stdio: ['pipe', 'ignore', 'pipe'], env: { PATH: process.env.PATH, SMTP_USER: c.user, SMTP_PASS: c.pass } });
    let err = '';
    p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve() : reject(new Error(`curl SMTP exit ${code}: ${oneLine(err).slice(0, 300)}`)));
    p.stdin.end(msg);
  });
  return msg.match(/^Message-ID: (.+)$/m)[1].trim();
}
