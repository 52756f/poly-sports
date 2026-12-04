// rankings-reminder — every Tuesday (Europe/Vienna) a mail reminder to upload the new ATP/WTA ranking PDFs.
// Sends at 08:00 if a list was not uploaded this Tuesday yet, and once more at 18:00 if still missing. One mail per slot.
import { sql } from '../lib/db.mjs';
import { sendMail, mailConfig } from '../lib/mail.mjs';

const TZ = 'Europe/Vienna';
const SLOTS = [8, 18];
const URL = 'https://vpsone.abf24.net/dashboard/#status';

function local(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false })
    .formatToParts(now).map(x => [x.type, x.value]));
  return { weekday: p.weekday, date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

export async function run({ live = false, log = console.log } = {}) {
  const t = local();
  if (t.weekday !== 'Tue') return 'kein Dienstag';
  const slot = [...SLOTS].reverse().find(h => t.hour >= h);
  if (slot === undefined) return `Dienstag, vor ${SLOTS[0]}:00`;

  // Uploaded this Tuesday (local date)?
  const rows = await sql`
    SELECT t.tour, max(u.uploaded_at) AS at FROM (VALUES ('atp'), ('wta')) t(tour)
    LEFT JOIN ps_ranking_uploads u ON u.tour = t.tour GROUP BY t.tour`;
  const missing = rows.filter(r => !r.at || local(r.at).date !== t.date).map(r => r.tour.toUpperCase());
  if (!missing.length) return 'beide Ranglisten heute schon hochgeladen';

  const key = `rankings_reminder_${t.date.replaceAll('-', '')}_${slot}`;
  const [sent] = await sql`SELECT 1 FROM ps_metrics WHERE key = ${key}`;
  if (sent) return `Erinnerung ${slot}:00 schon gesendet`;

  const subject = `Tennis-Ranglisten hochladen (${missing.join(' + ')})`;
  const text = [
    'Hallo,', '',
    `heute ist Dienstag – die neuen Tennis-Ranglisten fehlen noch: ${missing.join(' und ')}.`, '',
    'Bitte im Dashboard auf der Seite Status hochladen:',
    '  ATP: singles_entry_numerical.pdf', '  WTA: Singles_Numeric.pdf', '',
    URL, '',
    'Ohne aktuelle Listen rechnet Strategie B (Ranglisten-Modell) mit alten Plätzen.', '',
    '– poly-sports',
  ].join('\n');
  if (!live) return `Test: würde Mail senden „${subject}“`;
  const cfg = mailConfig();
  if (!cfg.ok) return `Mail nicht möglich: ${cfg.missing.join(', ')} fehlt in .env`;
  const id = await sendMail({ subject, text });
  await sql`INSERT INTO ps_metrics (key, value) VALUES (${key}, 1) ON CONFLICT DO NOTHING`;
  log(`reminder sent (${missing.join('+')}) ${id}`);
  return `Erinnerung gesendet an ${cfg.to} (${missing.join(' + ')} fehlt)`;
}
