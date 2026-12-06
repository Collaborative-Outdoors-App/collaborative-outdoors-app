import { putVitals, getVitals } from '../services/groupVitals.js';

const SEND_EVERY_MS = 10_000;
let lastSent = 0;

const GroupHealthController = {
  // Call this for every heart-rate sample. It sends at most once every 10 seconds.
  async report({ groupId, bpm, maxHr, sharing }) {
    if (!groupId || !sharing || !maxHr) return false;
    const now = Date.now();
    if (now - lastSent < SEND_EVERY_MS) return false;
    lastSent = now;
    try {
      await putVitals(groupId, { sharing: true, bpm, pctOfMax: Math.round((bpm / maxHr) * 100) });
      return true;
    } catch (e) {
      console.log('GROUP VITALS SEND:', e.message); // offline or server problem: skip, the next sample retries
      return false;
    }
  },

  // Call when the user switches sharing off or disconnects. Removes their row for the group.
  async stopSharing(groupId) {
    lastSent = 0;
    if (!groupId) return;
    try { await putVitals(groupId, { sharing: false }); } catch (e) { console.log('GROUP VITALS STOP:', e.message); }
  },

  async loadGroup(groupId) {
    if (!groupId) return [];
    return (await getVitals(groupId)).members;
  },
};

export default GroupHealthController;
