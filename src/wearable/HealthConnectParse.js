const pad = (n) => String(n).padStart(2, '0');
export const localDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))));
  return sorted[i];
}


export function buildDailySummaries(hrRecords, stepRecords, days, now = new Date()) {
  const byDay = {};
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    byDay[localDay(d)] = { bpms: [], steps: 0, hasSteps: false };
  }
  for (const rec of hrRecords || []) {
    for (const s of rec.samples || []) {
      const day = byDay[localDay(new Date(s.time))];
      if (day && Number.isFinite(s.beatsPerMinute)) day.bpms.push(s.beatsPerMinute);
    }
  }
  for (const rec of stepRecords || []) {
    const day = byDay[localDay(new Date(rec.startTime))];
    if (day && Number.isFinite(rec.count)) { day.steps += rec.count; day.hasSteps = true; }
  }
  return Object.keys(byDay).sort().map((date) => {
    const { bpms, steps, hasSteps } = byDay[date];
    const sorted = [...bpms].sort((a, b) => a - b);
    return {
      date,
      avgHr: bpms.length ? Math.round(bpms.reduce((a, b) => a + b, 0) / bpms.length) : null,
      maxHr: bpms.length ? sorted[sorted.length - 1] : null,
      restingHr: bpms.length ? percentile(sorted, 0.1) : null, 
      steps: hasSteps ? steps : null,
      distanceKm: null,   
      activeMinutes: null, 
    };
  });
}
