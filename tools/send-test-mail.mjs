#!/usr/bin/env node
// Sends one test mail with the SMTP settings from poly-sports/.env. Usage: node tools/send-test-mail.mjs
const { sendMail, mailConfig } = await import('../lib/mail.mjs');
const c = mailConfig();
if (!c.ok) { console.error(`SMTP-Einstellungen fehlen in .env: ${c.missing.join(', ')}`); process.exit(1); }
const id = await sendMail({ subject: 'poly-sports Testmail', text: 'Der Mailversand von poly-sports funktioniert.\n\n– poly-sports' });
console.log(`gesendet an ${c.to} (${id})`);
