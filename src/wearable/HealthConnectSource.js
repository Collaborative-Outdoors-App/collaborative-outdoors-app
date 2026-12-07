import { Platform } from 'react-native';
import { initialize, requestPermission, readRecords } from 'react-native-health-connect';
import { buildDailySummaries } from './HealthConnectParse';
import { setHealthSource } from './HealthSource';

const PERMISSIONS = [
  { accessType: 'read', recordType: 'HeartRate' },
  { accessType: 'read', recordType: 'Steps' },
];

export const healthConnectSource = {
  name: 'Health Connect',
  simulated: false,

  async isAvailable() {
    if (Platform.OS !== 'android') return false;
    try { return await initialize(); } catch { return false; }
  },

  async getDailySummaries(days) {
    await initialize();
    const end = new Date();
    const start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - (days - 1)); // local midnight
    const timeRangeFilter = { operator: 'between', startTime: start.toISOString(), endTime: end.toISOString() };
    const [hr, steps] = await Promise.all([
      readRecords('HeartRate', { timeRangeFilter }),
      readRecords('Steps', { timeRangeFilter }),
    ]);
    return buildDailySummaries(hr.records, steps.records, days, end);
  },
};


export async function connectHealthConnect() {
  if (Platform.OS !== 'android') return { ok: false, reason: 'Health Connect is only available on Android.' };
  try {
    if (!(await initialize())) return { ok: false, reason: 'Health Connect is not available on this device.' };
    const granted = await requestPermission(PERMISSIONS);
    const has = (t) => granted.some((g) => g.recordType === t && g.accessType === 'read');
    if (!has('HeartRate') || !has('Steps')) return { ok: false, reason: 'Permission was not granted.' };
    setHealthSource(healthConnectSource);
    return { ok: true };
  } catch (e) {
    console.log('HEALTH CONNECT:', e?.message || e);
    return { ok: false, reason: 'Could not connect to Health Connect.' };
  }
}
