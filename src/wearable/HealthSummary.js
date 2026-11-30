import { getHealthSource } from './HealthSource';
import { parseDob, ageFromDob } from '../utils/age';

export const RANGES = [
  { label: '7 days', days: 7 },
  { label: '30 days', days: 30 },
];

const nums = (rows, key) => rows.map((r) => r[key]).filter((v) => Number.isFinite(v));
const mean = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
const sum = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) : null);

const HealthSummaryController = {
  // Tanaka formula, same as the overexertion monitor.
  maxHeartRate(dateOfBirth) {
    const d = parseDob(dateOfBirth);
    const age = d ? ageFromDob(d) : null;
    return age === null ? null : Math.round(208 - 0.7 * age);
  },

  async load({ days, dateOfBirth }) {
    const source = getHealthSource();
    if (!(await source.isAvailable())) {
      return { source: source.name, simulated: !!source.simulated, available: false, days: [], totals: null };
    }
    const rows = await source.getDailySummaries(days);
    const maxHr = HealthSummaryController.maxHeartRate(dateOfBirth);
    const peaks = nums(rows, 'maxHr');
    const peak = peaks.length ? Math.max(...peaks) : null;
    const dist = sum(nums(rows, 'distanceKm'));
    return {
      source: source.name,
      simulated: !!source.simulated,
      available: true,
      days: rows,
      maxHr,
      peakPctOfMax: peak && maxHr ? Math.round((peak / maxHr) * 100) : null,
      totals: {
        avgHr: mean(nums(rows, 'avgHr')),
        restingHr: mean(nums(rows, 'restingHr')),
        peakHr: peak,
        steps: sum(nums(rows, 'steps')),
        distanceKm: dist === null ? null : Math.round(dist * 10) / 10,
        activeMinutes: sum(nums(rows, 'activeMinutes')),
      },
    };
  },
};

export default HealthSummaryController;