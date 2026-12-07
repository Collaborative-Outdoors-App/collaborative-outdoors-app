function seeded(seed) {
  let x = seed % 2147483647;
  if (x <= 0) x += 2147483646;
  return () => (x = (x * 16807) % 2147483647) / 2147483647;
}

const isoDay = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export const simulatedSource = {
  name: 'Sample data',
  simulated: true,
  isAvailable: async () => true,
  async getDailySummaries(days) {
    const out = [];
    const today = new Date();
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
      const rand = seeded(d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate());
      const hikeDay = rand() > 0.55;
      const restingHr = Math.round(56 + rand() * 8);
      const avgHr = Math.round(restingHr + 12 + (hikeDay ? 25 + rand() * 15 : rand() * 10));
      out.push({
        date: isoDay(d),
        restingHr,
        avgHr,
        maxHr: Math.round(avgHr + (hikeDay ? 45 + rand() * 25 : 20 + rand() * 15)),
        steps: Math.round(hikeDay ? 12000 + rand() * 9000 : 3000 + rand() * 5000),
        distanceKm: Math.round((hikeDay ? 7 + rand() * 8 : 2 + rand() * 4) * 10) / 10,
        activeMinutes: Math.round(hikeDay ? 90 + rand() * 120 : 15 + rand() * 30),
      });
    }
    return out;
  },
};

let active = simulatedSource;
export const getHealthSource = () => active;
export const setHealthSource = (source) => { active = source; };
