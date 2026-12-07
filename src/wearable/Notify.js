import { sendOverexertionAlert } from '../services/alert.js';

export async function notifyOverexertion({ bpm, maxHr, pctOfMax }) {
  const pct = pctOfMax ?? (bpm && maxHr ? Math.round((bpm / maxHr) * 100) : null);
  if (!Number.isFinite(bpm) || !Number.isFinite(pct)) return { ok: false, reason: 'no reading' };
  const r = await sendOverexertionAlert({ bpm, pctOfMax: pct });
  if (!r.ok) console.log('ALERT SMS:', r.reason);
  return r;
}