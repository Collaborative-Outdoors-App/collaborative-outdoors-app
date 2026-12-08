import { useState, useEffect, useCallback } from "react";
import { AppState } from "react-native";
import AchievementUnlockedPopup from "./AchievementUnlockedPopup";
import { syncPendingHikes } from "../services/saveHikeService";

export default function PendingHikeSync() {
  const [state, setState] = useState({ queue: [], total: 0 });

  const trySync = useCallback(async () => {
    const earned = await syncPendingHikes();
    if (earned.length > 0) {
      setState((prev) => ({
        queue: [...prev.queue, ...earned],
        total: prev.queue.length === 0 ? earned.length : prev.total + earned.length,
      }));
    }
  }, []);

  useEffect(() => {
    trySync();
    const sub = AppState.addEventListener("change", (s) => s === "active" && trySync());
    const timer = setInterval(trySync, 5000);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [trySync]);

  const handleDismiss = useCallback(() => {
    setState((prev) => {
      const next = prev.queue.slice(1);
      return { queue: next, total: next.length === 0 ? 0 : prev.total };
    });
  }, []);

  return (
    <AchievementUnlockedPopup
      visible={state.queue.length > 0}
      achievement={state.queue[0]}
      currentIndex={state.total - state.queue.length + 1}
      totalCount={state.total}
      onDismiss={handleDismiss}
    />
  );
}
