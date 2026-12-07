import { getAuthToken } from '../firebase/token';

const API_URL = process.env.EXPO_PUBLIC_HIKE_API_URL;

async function call(method, groupId, body) {
  if (!API_URL) throw new Error('EXPO_PUBLIC_HIKE_API_URL is not set');
  const token = await getAuthToken();
  const res = await fetch(`${API_URL}/groups/${encodeURIComponent(groupId)}/vitals`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`Group vitals HTTP ${res.status}`);
  return res.json();
}

export const putVitals = (groupId, body) => call('PUT', groupId, body);
export const getVitals = (groupId) => call('GET', groupId);
