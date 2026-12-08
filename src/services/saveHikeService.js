import AsyncStorage from "@react-native-async-storage/async-storage";
import { auth } from "../firebase/firebaseConfig";

const API_URL = process.env.EXPO_PUBLIC_HIKE_API_URL;
const PENDING_HIKES_KEY = "@outdoorz/pending_hikes";
let isSyncing = false;

// Current time in the format the API expects: YYYY-MM-DDTHH:MM:SSZ
const nowUtc = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

// Get Firebase JWT token for API Gateway authentication.
const getAuthHeaders = async () => {
  const user = auth.currentUser;
  if (!user) throw new Error("Not signed in");

  const token = await user.getIdToken();

  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  };
};

/** Save a finished hike for the signed-in user. */
export async function saveHike({ seconds, distanceKm, endTime = nowUtc() }) {
  const headers = await getAuthHeaders();
  const signal = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(5000) : undefined;

  const response = await fetch(`${API_URL}/hikes`, {
    method: "POST",
    headers,
    signal,
    body: JSON.stringify({
      endTime,
      durationMins: Math.max(1, Math.round(seconds / 60)),
      distanceKm: Math.round(distanceKm * 100) / 100,
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    const err = new Error(`Save failed (${response.status}): ${text}`);
    err.status = response.status;
    throw err;
  }

  return response.json();
}

async function getPendingHikes() {
  try {
    const raw = await AsyncStorage.getItem(PENDING_HIKES_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

/** Save a hike immediately, or queue it in AsyncStorage if offline. */
export async function saveHikeWithOfflineQueue({ seconds, distanceKm }) {
  const hike = { seconds, distanceKm, endTime: nowUtc() };
  try {
    return await saveHike(hike);
  } catch (err) {
    if (!auth.currentUser || (err.status && err.status >= 400 && err.status < 500)) throw err;
    const queue = await getPendingHikes();
    queue.push(hike);
    await AsyncStorage.setItem(PENDING_HIKES_KEY, JSON.stringify(queue));
    return { queued: true, newAchievements: [] };
  }
}

/** Submit any queued offline hikes and return newly unlocked achievements. */
export async function syncPendingHikes() {
  if (isSyncing || !auth.currentUser) return [];
  const queue = await getPendingHikes();
  if (queue.length === 0) return [];

  isSyncing = true;
  const remaining = [];
  const earned = [];

  try {
    for (const hike of queue) {
      try {
        const res = await saveHike(hike);
        if (Array.isArray(res?.newAchievements)) {
          earned.push(...res.newAchievements);
        }
      } catch (err) {
        if (!err.status || err.status >= 500) remaining.push(hike);
      }
    }
    if (remaining.length > 0) {
      await AsyncStorage.setItem(PENDING_HIKES_KEY, JSON.stringify(remaining));
    } else {
      await AsyncStorage.removeItem(PENDING_HIKES_KEY);
    }
  } finally {
    isSyncing = false;
  }

  return earned;
}

/**
 * Fetch the signed-in user's hikes and daily totals.
 *
 * @param {number} days - Number of calendar days to retrieve.
 * @param {string} metric - "distance" or "hiking_time".
 * @param {string} tz - User's IANA timezone.
 */
export async function getHikes(
  days = 30,
  metric = "distance",
  tz = Intl.DateTimeFormat().resolvedOptions().timeZone
) {
  const headers = await getAuthHeaders();

  const params = new URLSearchParams({
    metric,
    days: String(days),
    tz,
  });

  const response = await fetch(`${API_URL}/hikes?${params.toString()}`, {
    method: "GET",
    headers,
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Fetch failed (${response.status}): ${text}`);
  }

  return response.json();
}
