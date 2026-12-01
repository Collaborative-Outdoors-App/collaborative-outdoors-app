import { useState, useMemo, useRef, useEffect, useCallback } from "react";
import { StatusBar } from "expo-status-bar";
import { StyleSheet, View, Keyboard, TouchableOpacity, Text, Alert, AppState, PermissionsAndroid, Platform } from "react-native";
import { useNavigation } from "@react-navigation/native";
import * as Notifications from "expo-notifications";
import {
  Map,
  Camera,
  GeoJSONSource,
  Layer,
  UserLocation,
  LocationManager,
  LogManager,
  useCurrentPosition,
  Marker,
} from "@maplibre/maplibre-react-native";
import { getTrailGeometry } from "../constants/trails/geometry";
import trailsData from "../constants/trails/trails.json";
import TrailDetailsPanel from "../components/TrailDetailsPanel";
import TrailSearchBar from "../components/TrailSearchBar";
import DistanceFilter from "../components/DistanceFilter";
import HikeActivityPanel from "../components/HikeActivityPanel";
import GroupVitalsPanel from "../components/GroupVitalsPanel";
import LocationButton from "../components/LocationButton";
import HikeSummaryPopup from "../components/HikeSummaryPopup";
import AchievementUnlockedPopup from "../components/AchievementUnlockedPopup";
import { useActiveHike } from "../context/ActiveHikeContext";
import { saveHikeWithOfflineQueue } from "../services/saveHikeService";
import { calculateDistanceKm } from "../utils/geo";

const MAPTILER_API_KEY = "4UhJpV0jRJOhzjgVw2b0";
const MAP_STYLE_URL = `https://api.maptiler.com/maps/basic-v2/style.json?key=${MAPTILER_API_KEY}`;
const INITIAL_VIEW_STATE = { center: [trailsData[0].start.lon, trailsData[0].start.lat], zoom: 12 };
const FIT_BOUNDS_PADDING = { top: 110, bottom: 200, left: 60, right: 60 };

// Hoisted layer styles to avoid recreating objects each render (MapLibre performance)
const LINE_LAYOUT = { "line-cap": "round", "line-join": "round" };
const CASING_PAINT = { "line-color": "#ffffff", "line-width": 8, "line-opacity": 0.9 };
const LINE_PAINT = { "line-color": "#ea580c", "line-width": 5, "line-opacity": 0.95 };
const PUCK_WHITE = { "circle-radius": 9, "circle-color": "#ffffff", "circle-pitch-alignment": "map" };
const PUCK_BLUE = { "circle-radius": 6, "circle-color": "#33B5E5", "circle-pitch-alignment": "map" };
const PUCK_GRAY = { "circle-radius": 6, "circle-color": "#9ca3af", "circle-pitch-alignment": "map" };

const HIKE_PANEL_BTNS = [
  { key: "activity", label: "⏱ Activity" },
  { key: "vitals", label: "❤️ Vitals" },
];

const GPS_ALERT_ID = "gps-lost-alert";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

LogManager.onLog(({ level, message }) => {
  if (level === "error" && (message.includes("Failed to load sprite") || message.includes("timeout"))) {
    console.warn(`[MapLibre] ${message}`);
    return true;
  }
  return false;
});

export default function TrailSearchScreen() {
  const navigation = useNavigation();
  const {
    hikeActive,
    hikeTrail,
    hikeSeconds,
    hikeDistanceKm,
    activeHikePanel,
    setActiveHikePanel,
    startHike,
    endHike,
    setIsPaused,
  } = useActiveHike();

  const [selectedTrailId, setSelectedTrailId] = useState(null);
  const [distanceFilter, setDistanceFilter] = useState(null);
  const [showSummary, setShowSummary] = useState(false);
  const [achievementQueue, setAchievementQueue] = useState([]);
  const [totalUnlockedCount, setTotalUnlockedCount] = useState(0);
  const [currentZoom, setCurrentZoom] = useState(INITIAL_VIEW_STATE.zoom);
  const [saveStatus, setSaveStatus] = useState("idle"); // "idle" | "saving" | "saved" | "error"
  const cameraRef = useRef(null);
  const currentPosition = useCurrentPosition();
  const [canTrackLocation, setCanTrackLocation] = useState(true);

  useEffect(() => {
    if (currentPosition?.coords) setCanTrackLocation(true);
  }, [currentPosition]);

  useEffect(() => {
    let wasGranted = false;
    const checkLocation = async (prompt = false) => {
      let granted =
        Platform.OS !== "android" ||
        (await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION)) ||
        (await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION));

      if (!granted && prompt) granted = await LocationManager.requestPermissions();
      if (granted && !wasGranted) {
        LocationManager.stop();
        LocationManager.start();
      }
      wasGranted = granted;

      if (!granted) {
        setCanTrackLocation(false);
        return;
      }

      const pos = await LocationManager.getCurrentPosition();
      setCanTrackLocation(Boolean(pos?.coords));
    };

    checkLocation(true);
    const sub = AppState.addEventListener("change", (s) => s === "active" && checkLocation(false));
    const timer = setInterval(() => checkLocation(false), 3000);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, []);

  const gpsAlertShownRef = useRef(false);

  useEffect(() => {
    if (hikeActive) Notifications.requestPermissionsAsync();
  }, [hikeActive]);

  useEffect(() => {
    const showGpsAlert = hikeActive && Boolean(currentPosition?.coords) && !canTrackLocation;

    if (showGpsAlert && !gpsAlertShownRef.current) {
      gpsAlertShownRef.current = true;
      (async () => {
        if (Platform.OS === "android") {
          await Notifications.setNotificationChannelAsync("gps-alerts", {
            name: "GPS Tracking Alerts",
            importance: Notifications.AndroidImportance.HIGH,
          });
        }
        if (!gpsAlertShownRef.current) return;
        await Notifications.scheduleNotificationAsync({
          identifier: GPS_ALERT_ID,
          content: {
            title: "Location Not Tracked",
            body: "Location is not being tracked, turn on location permissions.",
            sticky: true,
            autoDismiss: false,
          },
          trigger: Platform.OS === "android" ? { channelId: "gps-alerts" } : null,
        });
      })();
    } else if (!showGpsAlert && gpsAlertShownRef.current) {
      gpsAlertShownRef.current = false;
      Notifications.dismissNotificationAsync(GPS_ALERT_ID);
    }
  }, [hikeActive, currentPosition, canTrackLocation]);

  useEffect(() => {
    return () => {
      if (gpsAlertShownRef.current) {
        gpsAlertShownRef.current = false;
        Notifications.dismissNotificationAsync(GPS_ALERT_ID);
      }
    };
  }, []);

  const handleEndHike = useCallback(async () => {
    setIsPaused(true);
    setShowSummary(true);

    if (saveStatus === "saving" || saveStatus === "saved") return; // ignore double taps

    setSaveStatus("saving");
    try {
      const response = await saveHikeWithOfflineQueue({ seconds: hikeSeconds, distanceKm: hikeDistanceKm });
      const earnedAchievements = response?.newAchievements ?? [];

      console.log("SAVED!");
      console.log("Earned achievements:", earnedAchievements);

      if (Array.isArray(earnedAchievements) && earnedAchievements.length > 0) {
        setAchievementQueue(earnedAchievements);
        setTotalUnlockedCount(earnedAchievements.length);
      }

      setSaveStatus("saved");
    } catch (err) {
      console.warn("Failed to save hike:", err.message);
      setSaveStatus("error");
    }
  }, [hikeSeconds, hikeDistanceKm, saveStatus, setIsPaused]);

  const handleDismissAchievement = useCallback(() => {
    setAchievementQueue((prev) => prev.slice(1));
  }, []);

  // Called from the popup: reset everything and go home (hike is NOT persistent after completion)
  const handleReturnHome = useCallback(() => {
    setShowSummary(false);
    endHike();
    setSelectedTrailId(null);
    setAchievementQueue([]);
    setTotalUnlockedCount(0);
    setSaveStatus("idle");
    navigation.navigate("Home");
  }, [endHike, navigation]);

  const handleZoomToUserLocation = async () => {
    let coords = currentPosition?.coords || (await LocationManager.getCurrentPosition())?.coords;
    if (!coords && (await LocationManager.requestPermissions())) {
      LocationManager.start();
      coords = (await LocationManager.getCurrentPosition())?.coords;
    }
    if (coords && cameraRef.current) {
      cameraRef.current.flyTo({ center: [coords.longitude, coords.latitude], zoom: 15, duration: 1000 });
    }
  };

  const filteredTrails = useMemo(() => {
    if (!distanceFilter || distanceFilter.id === "all") return trailsData;
    return trailsData.filter((t) => {
      const len = t.lengthKm ?? 0;
      return (distanceFilter.min == null || len >= distanceFilter.min) &&
             (distanceFilter.max == null || len <= distanceFilter.max);
    });
  }, [distanceFilter]);

  const selectedTrail = useMemo(() => {
    const raw = hikeActive && hikeTrail
      ? hikeTrail
      : selectedTrailId
      ? trailsData.find((t) => String(t.trailId) === String(selectedTrailId))
      : null;
    if (!raw) return null;
    const fromData = trailsData.find((t) => String(t.trailId) === String(raw.trailId || raw.id));
    return fromData ? { ...raw, ...fromData } : raw;
  }, [hikeActive, hikeTrail, selectedTrailId]);

  const isLinearTrail = Boolean(selectedTrail?.linear);

  const bottomOffset = hikeActive
    ? activeHikePanel === "vitals" ? 315 : activeHikePanel === "activity" ? (isLinearTrail ? 315 : 220) : 24
    : selectedTrailId ? 140 : 24;

  const selectedGeometry = useMemo(
    () => (selectedTrail ? getTrailGeometry(selectedTrail.trailId) : null),
    [selectedTrail]
  );

  const visibleTrails = useMemo(() => {
    return hikeActive ? (selectedTrail ? [selectedTrail] : []) : filteredTrails;
  }, [hikeActive, selectedTrail, filteredTrails]);

  useEffect(() => {
    if (hikeActive && hikeTrail?.bbox && cameraRef.current) {
      cameraRef.current.fitBounds(
        [hikeTrail.bbox.west, hikeTrail.bbox.south, hikeTrail.bbox.east, hikeTrail.bbox.north],
        { padding: FIT_BOUNDS_PADDING, duration: 600 }
      );
    }
  }, [hikeActive, hikeTrail]);

  const handleSelectTrail = (id) => {
    setSelectedTrailId(id);
    const trail = trailsData.find((t) => String(t.trailId) === String(id));
    if (trail?.bbox && cameraRef.current) {
      cameraRef.current.fitBounds(
        [trail.bbox.west, trail.bbox.south, trail.bbox.east, trail.bbox.north],
        { padding: FIT_BOUNDS_PADDING, duration: 900 }
      );
    }
  };

  const handleRegionDidChange = useCallback((event) => {
    const zoom = event?.nativeEvent?.zoom ?? event?.zoom;
    if (typeof zoom === "number") {
      setCurrentZoom(zoom);
    }
  }, []);

  return (
    <View style={styles.container}>
      <StatusBar style="dark" />
      {!hikeActive && (
        <>
          <TrailSearchBar onSelectTrail={handleSelectTrail} trails={filteredTrails} />
          <DistanceFilter onFilterChange={setDistanceFilter} />
        </>
      )}
      {hikeActive && (
        <TouchableOpacity
          style={styles.backButton}
          onPress={() => navigation.navigate("Home")}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="Go to home screen"
        >
          <Text style={styles.backButtonText}>‹</Text>
        </TouchableOpacity>
      )}
      <Map
        style={styles.map}
        mapStyle={MAP_STYLE_URL}
        onRegionDidChange={handleRegionDidChange}
        onPress={Keyboard.dismiss}
      >
        <Camera ref={cameraRef} initialViewState={INITIAL_VIEW_STATE} />
        {selectedGeometry && (
          <GeoJSONSource id="selected-trail-path-source" data={selectedGeometry}>
            <Layer
              id="trail-path-casing"
              type="line"
              layout={LINE_LAYOUT}
              paint={CASING_PAINT}
              beforeId={currentPosition ? "mlrn-user-location-puck-white" : undefined}
            />
            <Layer
              id="trail-path-line"
              type="line"
              layout={LINE_LAYOUT}
              paint={LINE_PAINT}
              beforeId={currentPosition ? "mlrn-user-location-puck-white" : undefined}
            />
          </GeoJSONSource>
        )}

        <UserLocation animated>
          <Layer type="circle" id="mlrn-user-location-puck-white" paint={PUCK_WHITE} />
          <Layer
            type="circle"
            id="mlrn-user-location-puck-blue"
            paint={canTrackLocation ? PUCK_BLUE : PUCK_GRAY}
          />
        </UserLocation>

        {visibleTrails.map((trail) => {
          const isSelected = String(trail.trailId) === String(selectedTrailId);
          // Show label if:
          // 1. This trail is selected (always show active selection's label)
          // 2. No trail is selected AND zoomed in (hide when another trail has details displayed or when zoomed out)
          const showLabel = isSelected || (!selectedTrailId && currentZoom >= 12.5);

          return (
            <Marker
              key={String(trail.trailId)}
              id={`marker-${trail.trailId}`}
              lngLat={[trail.start.lon, trail.start.lat]}
              anchor="center"
              onPress={() => handleSelectTrail(trail.trailId)}
            >
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => handleSelectTrail(trail.trailId)}
                style={styles.markerContainer}
              >
                <View style={[styles.markerGlow, isSelected && styles.markerGlowSelected]}>
                  <View style={[styles.markerDot, isSelected && styles.markerDotSelected]} />
                </View>
                {showLabel && (
                  <View style={[styles.markerLabelBox, isSelected && styles.markerLabelBoxSelected]}>
                    <Text
                      style={[styles.markerLabelText, isSelected && styles.markerLabelTextSelected]}
                      numberOfLines={1}
                    >
                      {trail.name}
                    </Text>
                  </View>
                )}
              </TouchableOpacity>
            </Marker>
          );
        })}
      </Map>

      <LocationButton onPress={handleZoomToUserLocation} style={{ bottom: bottomOffset }} />

      {hikeActive && (
        <View style={[styles.hikeButtonsRow, { bottom: bottomOffset }]}>
          {HIKE_PANEL_BTNS.map(({ key, label }) => {
            const isActive = activeHikePanel === key;
            return (
              <TouchableOpacity
                key={key}
                style={[styles.hikeButton, isActive && styles.hikeButtonActive]}
                onPress={() => setActiveHikePanel(isActive ? null : key)}
              >
                <Text style={[styles.hikeButtonText, isActive && styles.hikeButtonTextActive]}>
                  {label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      )}

      {hikeActive ? (
        <>
          {activeHikePanel === "activity" && (
            <HikeActivityPanel
              trail={selectedTrail}
              seconds={hikeSeconds}
              distanceKm={hikeDistanceKm}
              userPosition={currentPosition?.coords}
              onEndHike={handleEndHike}
              onMinimize={() => setActiveHikePanel(null)}
            />
          )}
          {activeHikePanel === "vitals" && (
            <GroupVitalsPanel onMinimize={() => setActiveHikePanel(null)} />
          )}
        </>
      ) : (
        <TrailDetailsPanel
          trail={selectedTrail}
          onClose={() => setSelectedTrailId(null)}
          onStartHike={() => {
            if (!currentPosition?.coords || !canTrackLocation) {
              Alert.alert("Location Required", "Please turn on location permissions to start a hike.");
              return;
            }
            startHike(selectedTrail, {
              latitude: currentPosition.coords.latitude,
              longitude: currentPosition.coords.longitude,
            });
            setAchievementQueue([]);
            setTotalUnlockedCount(0);
            setSaveStatus("idle");
          }}
        />
      )}

      <HikeSummaryPopup
        visible={showSummary}
        trail={selectedTrail}
        seconds={hikeSeconds}
        distanceKm={hikeDistanceKm}
        isCheckingAchievements={saveStatus === "saving"}
        onReturnHome={handleReturnHome}
      />

      <AchievementUnlockedPopup
        visible={achievementQueue.length > 0}
        achievement={achievementQueue[0]}
        currentIndex={totalUnlockedCount - achievementQueue.length + 1}
        totalCount={totalUnlockedCount}
        onDismiss={handleDismissAchievement}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  map: { flex: 1 },
  backButton: {
    position: "absolute",
    top: 52,
    left: 16,
    zIndex: 20,
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: "#ffffff",
    alignItems: "center",
    justifyContent: "center",
    elevation: 5,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
  },
  backButtonText: {
    color: "#2F5D46",
    fontSize: 30,
    lineHeight: 32,
    marginTop: -2,
    marginRight: 2,
    fontWeight: "600",
  },
  hikeButtonsRow: {
    position: "absolute",
    left: 16,
    flexDirection: "row",
    gap: 8,
    zIndex: 10,
  },
  hikeButton: {
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 20,
    backgroundColor: "#ffffff",
    elevation: 4,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 4,
  },
  hikeButtonActive: { backgroundColor: "#0f172a" },
  hikeButtonText: { fontSize: 13, fontWeight: "700", color: "#334155" },
  hikeButtonTextActive: { color: "#ffffff" },
  markerContainer: {
    alignItems: "center",
    justifyContent: "center",
  },
  markerGlow: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: "rgba(37, 99, 235, 0.2)",
    alignItems: "center",
    justifyContent: "center",
  },
  markerGlowSelected: {
    backgroundColor: "rgba(234, 88, 12, 0.25)",
    width: 30,
    height: 30,
    borderRadius: 15,
  },
  markerDot: {
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: "#2563eb",
    borderWidth: 2.5,
    borderColor: "#ffffff",
  },
  markerDotSelected: {
    backgroundColor: "#ea580c",
  },
  markerLabelBox: {
    marginTop: 3,
    backgroundColor: "rgba(255, 255, 255, 0.92)",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 0.5,
    borderColor: "#cbd5e1",
    maxWidth: 140,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.15,
    shadowRadius: 2,
    elevation: 2,
  },
  markerLabelBoxSelected: {
    backgroundColor: "#0f172a",
    borderColor: "#0f172a",
  },
  markerLabelText: {
    fontSize: 11,
    fontWeight: "600",
    color: "#0f172a",
    textAlign: "center",
  },
  markerLabelTextSelected: {
    color: "#ffffff",
  },
});