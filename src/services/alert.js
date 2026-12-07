import { getAuthToken } from '../firebase/token';

const API_URL = process.env.EXPO_PUBLIC_HIKE_API_URL;

export async function sendOverexertionAlert({ bpm, pctOfMax }) {
  if (!API_URL) return { ok: false, reason: 'EXPO_PUBLIC_HIKE_API_URL is not set' };
  try {
    const token = await getAuthToken();
    const res = await fetch(`${API_URL}/alerts`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ bpm, pctOfMax }),
    });
    if (res.status === 429) return { ok: false, reason: 'cooldown' };
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: e.message }; 
  }
}
