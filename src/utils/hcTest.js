import { initialize, requestPermission, readRecords } from 'react-native-health-connect';

export async function testHealthConnect() {
  try {
    const ok = await initialize();
    console.log('HC initialize:', ok);
    if (!ok) return;
    const granted = await requestPermission([
      { accessType: 'read', recordType: 'HeartRate' },
      { accessType: 'read', recordType: 'Steps' },
    ]);
    console.log('HC granted:', JSON.stringify(granted));
  } catch (e) {
    console.log('HC error:', e?.message || e);
  }
}

export async function testRead() {
  const end = new Date();
  const start = new Date(end.getTime() - 7 * 24 * 60 * 60 * 1000);
  const timeRangeFilter = { operator: 'between', startTime: start.toISOString(), endTime: end.toISOString() };
  try {
    const hr = await readRecords('HeartRate', { timeRangeFilter });
    console.log('HC HeartRate:', JSON.stringify(hr).slice(0, 1500));
    const steps = await readRecords('Steps', { timeRangeFilter });
    console.log('HC Steps:', JSON.stringify(steps).slice(0, 1500));
  } catch (e) {
    console.log('HC read error:', e?.message || e);
  }
}