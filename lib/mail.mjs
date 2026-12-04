// Plain-text mail via SMTP (settings in poly-sports/.env: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS; optional MAIL_TO (default: SMTP_USER), MAIL_FROM).
// .env is re-read on every call so new settings work without restarting the worker.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import nodemailer from 'nodemailer';

const ENV = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), '.env');

export function mailConfig() {
  try { process.loadEnvFile(ENV); } catch { /* keep current env */ }
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_TO, MAIL_FROM } = process.env;
  // Recipient defaults to the SMTP login (user decision 2026-12-04).
  const missing = ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS'].filter(k => !process.env[k]);
  return { ok: !missing.length, missing, host: SMTP_HOST, port: Number(SMTP_PORT || 587), user: SMTP_USER, pass: SMTP_PASS,
    to: MAIL_TO || SMTP_USER, from: MAIL_FROM || SMTP_USER };
}

export async function sendMail({ subject, text }) {
  const c = mailConfig();
  if (!c.ok) throw new Error(`SMTP-Einstellungen fehlen in .env: ${c.missing.join(', ')}`);
  const t = nodemailer.createTransport({ host: c.host, port: c.port, secure: c.port === 465, auth: { user: c.user, pass: c.pass } });
  const info = await t.sendMail({ from: `poly-sports <${c.from}>`, to: c.to, subject, text });
  return info.messageId;
}
