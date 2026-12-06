import AsyncStorage from "@react-native-async-storage/async-storage";
import { OfflineManager } from "@maplibre/maplibre-react-native";

export const STORAGE_KEY = "@outdoorz/offline_trail_maps";
export const DEBUG_FORCE_LOW_STORAGE_KEY = "@outdoorz/debug_force_low_storage";
export const MAPTILER_API_KEY = "4UhJpV0jRJOhzjgVw2b0";
export const MAP_STYLE_URL = `https://api.maptiler.com/maps/basic-v2/style.json?key=${MAPTILER_API_KEY}`;

let _debugForceLowStorage = false;

/**
 * Checks whether low storage space simulation is enabled.
 */
export async function isLowStorageForced() {
  try {
    const val = await AsyncStorage.getItem(DEBUG_FORCE_LOW_STORAGE_KEY);
    if (val !== null) {
      _debugForceLowStorage = val === "true";
      return _debugForceLowStorage;
    }
  } catch {}
  return _debugForceLowStorage;
}

/**
 * Enables or disables low storage space simulation for debugging.
 */
export async function setForceLowStorage(enabled) {
  _debugForceLowStorage = Boolean(enabled);
  try {
    await AsyncStorage.setItem(DEBUG_FORCE_LOW_STORAGE_KEY, String(_debugForceLowStorage));
  } catch {}
  return _debugForceLowStorage;
}

/**
 * Computes a buffered [west, south, east, north] bounding box for downloading
 * a trail's map area.
 */
export function getTrailDownloadBounds(trail, padding = 0.008) {
  if (!trail) return null;
  const bbox = trail.bbox;
  if (!bbox) {
    if (trail.start) {
      return [
        Number((trail.start.lon - padding).toFixed(6)),
        Number((trail.start.lat - padding).toFixed(6)),
        Number((trail.start.lon + padding).toFixed(6)),
        Number((trail.start.lat + padding).toFixed(6)),
      ];
    }
    return null;
  }

  const minLon = Math.min(bbox.west, bbox.east);
  const maxLon = Math.max(bbox.west, bbox.east);
  const minLat = Math.min(bbox.south, bbox.north);
  const maxLat = Math.max(bbox.south, bbox.north);

  // Buffer around the trail (at least padding, or 10% of span)
  const lonSpan = maxLon - minLon;
  const latSpan = maxLat - minLat;
  const lonPad = Math.max(padding, lonSpan * 0.1);
  const latPad = Math.max(padding, latSpan * 0.1);

  return [
    Number((minLon - lonPad).toFixed(6)),
    Number((minLat - latPad).toFixed(6)),
    Number((maxLon + lonPad).toFixed(6)),
    Number((maxLat + latPad).toFixed(6)),
  ];
}

/**
 * Retrieves all offline trail records from persistent storage.
 */
export async function getOfflineTrails() {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) || {};
  } catch (err) {
    console.error("[offlineMapService] Error reading offline trails:", err);
    return {};
  }
}

/**
 * Checks if a specific trail's map area is stored for offline use.
 */
export async function isTrailDownloaded(trailId) {
  if (!trailId) return false;
  const trails = await getOfflineTrails();
  return Boolean(trails[String(trailId)]);
}

/**
 * Retrieves metadata for a specific downloaded trail.
 */
export async function getDownloadedTrail(trailId) {
  if (!trailId) return null;
  const trails = await getOfflineTrails();
  return trails[String(trailId)] || null;
}

/**
 * Downloads the map area for a specific trail to device storage.
 * 
 * Uses MapLibre's native OfflineManager to download the style, sprites,
 * glyphs, and vector tiles directly into the native SQLite offline database.
 * Also stores metadata in AsyncStorage.
 */
export async function downloadTrailMap(trail, onProgress, onError) {
  if (await isLowStorageForced()) {
    const err = new Error("Insufficient storage.");
    err.code = "INSUFFICIENT_STORAGE";
    onError?.(err);
    throw err;
  }

  if (!trail) {
    const err = new Error("No trail provided to download.");
    onError?.(err);
    throw err;
  }

  const trailId = String(trail.trailId || trail.id);
  const bounds = getTrailDownloadBounds(trail);
  if (!bounds) {
    const err = new Error("Unable to determine map area coordinates for this trail.");
    onError?.(err);
    throw err;
  }

  const minZoom = 12;
  const maxZoom = 15;

  if (OfflineManager) {
    try {
      if (typeof OfflineManager.setTileCountLimit === "function") {
        OfflineManager.setTileCountLimit(20000);
      }
      if (typeof OfflineManager.setProgressEventThrottle === "function") {
        OfflineManager.setProgressEventThrottle(250);
      }

      // If an existing pack exists for this trail, clean it up before creating new pack
      try {
        const existingPacks = await OfflineManager.getPacks();
        for (const p of existingPacks) {
          if (p.metadata?.trailId === trailId) {
            await OfflineManager.deletePack(p.id);
          }
        }
      } catch (cleanErr) {
        console.warn("[offlineMapService] Could not clean prior pack:", cleanErr);
      }

      return await new Promise((resolve, reject) => {
        let isDone = false;
        let createdPackId = null;

        const cleanupAndFail = async (errorObj) => {
          if (isDone) return;
          isDone = true;
          clearInterval(watchdog);
          if (createdPackId && OfflineManager) {
            try {
              await OfflineManager.deletePack(createdPackId);
            } catch {}
          }
          onError?.(errorObj);
          reject(errorObj);
        };

        const watchdog = setInterval(async () => {
          if (isDone) return;
          try {
            const res = await fetch(MAP_STYLE_URL, { method: "HEAD", signal: AbortSignal.timeout(1500) });
            if (!res.ok) throw new Error("no_connection");
          } catch {
            cleanupAndFail(new Error("Connection lost, please retry"));
          }
        }, 1500);

        const progressListener = async (pack, status) => {
          if (isDone) return;
          createdPackId = pack.id;
          const pct = Math.min(100, Math.max(0, Math.round(status.percentage || 0)));
          onProgress?.({
            percentage: pct,
            completedCount: status.completedResourceCount || 0,
            totalCount: status.requiredResourceCount || 0,
            completedTileCount: status.completedTileCount || 0,
            state: status.state,
          });

          if ((status.state === "complete" || pct >= 100) && !isDone) {
            isDone = true;
            clearInterval(watchdog);
            try {
              const record = {
                trailId,
                name: trail.name,
                packId: pack.id,
                bounds,
                minZoom,
                maxZoom,
                downloadedAt: new Date().toISOString(),
                completedTileCount: status.completedTileCount || 0,
                completedResourceSize: status.completedResourceSize || 0,
              };

              const all = await getOfflineTrails();
              all[trailId] = record;
              await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(all));
              resolve(record);
            } catch (err) {
              cleanupAndFail(err);
            }
          }
        };

        const errorListener = (pack, err) => {
          const errorMsg =
            typeof err === "string"
              ? err
              : err?.message || "Connection lost, please retry";
          cleanupAndFail(new Error(errorMsg));
        };

        OfflineManager.createPack(
          {
            mapStyle: MAP_STYLE_URL,
            bounds,
            minZoom,
            maxZoom,
            metadata: {
              trailId,
              trailName: trail.name,
              downloadedAt: new Date().toISOString(),
            },
          },
          progressListener,
          errorListener
        ).catch((err) => {
          cleanupAndFail(err);
        });
      });
    } catch (nativeErr) {
      console.warn("[offlineMapService] Native createPack failed:", nativeErr);
      throw nativeErr;
    }
  }

  // Fallback simulation for environments without native TurboModule
  try {
    const res = await fetch(MAP_STYLE_URL, { method: "HEAD", signal: AbortSignal.timeout(3000) });
    if (!res.ok) throw new Error("no_connection");
  } catch {
    const err = new Error("Please connect to the internet to download.");
    onError?.(err);
    throw err;
  }
  return await new Promise((resolve, reject) => {
    let p = 0;
    let isDone = false;
    const interval = setInterval(async () => {
      if (isDone) return;

      // Periodically check connection during download
      try {
        const res = await fetch(MAP_STYLE_URL, { method: "HEAD", signal: AbortSignal.timeout(1200) });
        if (!res.ok) throw new Error("no_connection");
      } catch {
        isDone = true;
        clearInterval(interval);
        const err = new Error("Connection lost, please retry");
        onError?.(err);
        reject(err);
        return;
      }

      p += 10;
      if (p > 100) p = 100;
      onProgress?.({
        percentage: p,
        completedCount: p,
        totalCount: 100,
        state: p === 100 ? "complete" : "active",
      });
      if (p >= 100) {
        isDone = true;
        clearInterval(interval);
        const record = {
          trailId,
          name: trail.name,
          packId: `fallback_${trailId}_${Date.now()}`,
          bounds,
          minZoom,
          maxZoom,
          downloadedAt: new Date().toISOString(),
        };
        const all = await getOfflineTrails();
        all[trailId] = record;
        await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(all));
        resolve(record);
      }
    }, 300);
  });
}

/**
 * Removes downloaded offline map data for a trail.
 */
export async function deleteTrailMap(trailId) {
  if (!trailId) return {};
  const idStr = String(trailId);
  try {
    const all = await getOfflineTrails();
    const record = all[idStr];

    if (record?.packId && OfflineManager) {
      try {
        await OfflineManager.deletePack(record.packId);
      } catch (err) {
        console.warn("[offlineMapService] Could not delete native pack:", err);
      }
    }

    delete all[idStr];
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(all));
    return all;
  } catch (err) {
    console.error("[offlineMapService] Error deleting offline trail map:", err);
    throw err;
  }
}

/**
 * Clears MapLibre cache to facilitate testing offline maps.
 * 
 * @param {object} options
 * @param {boolean} [options.resetAll=false] - If true, resets the entire database
 *   (ambient cache + offline packs). If false, only clears the ambient cache
 *   (temporary browsing tiles) while preserving explicitly downloaded offline packs.
 */
export async function clearMapCache({ resetAll = false } = {}) {
  let clearedNative = false;

  if (OfflineManager) {
    try {
      if (resetAll) {
        if (typeof OfflineManager.resetDatabase === "function") {
          await OfflineManager.resetDatabase();
          clearedNative = true;
        }
      } else {
        if (typeof OfflineManager.clearAmbientCache === "function") {
          await OfflineManager.clearAmbientCache();
          clearedNative = true;
        }
      }
    } catch (err) {
      console.warn("[offlineMapService] Error clearing native map cache:", err);
    }
  }

  if (resetAll) {
    try {
      await AsyncStorage.removeItem(STORAGE_KEY);
    } catch (err) {
      console.warn("[offlineMapService] Error removing offline trails from AsyncStorage:", err);
    }
  }

  return { success: true, resetAll, clearedNative };
}


