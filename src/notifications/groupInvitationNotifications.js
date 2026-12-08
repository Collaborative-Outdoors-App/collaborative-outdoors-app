import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import {
  registerRemotePushToken,
  unregisterRemotePushToken,
} from "../services/groupChatService";

const PUSH_TOKEN_KEY = "outdoor-group-invitation-push-token";

export async function enableGroupInvitationNotifications() {
  if (Platform.OS !== "android") return null;

  await Notifications.setNotificationChannelAsync("default", {
    name: "Group invitations",
    importance: Notifications.AndroidImportance.HIGH,
  });

  let permission = await Notifications.getPermissionsAsync();
  if (permission.status !== "granted") {
    permission = await Notifications.requestPermissionsAsync();
  }
  if (permission.status !== "granted") return null;

  const projectId = Constants.easConfig?.projectId
    || Constants.expoConfig?.extra?.eas?.projectId;
  if (!projectId) {
    throw new Error("Expo project ID is missing; push notifications cannot be registered.");
  }

  const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
  await registerRemotePushToken(token);
  await AsyncStorage.setItem(PUSH_TOKEN_KEY, token);
  return token;
}

export async function disableGroupInvitationNotifications() {
  const token = await AsyncStorage.getItem(PUSH_TOKEN_KEY);
  if (!token) return;
  await unregisterRemotePushToken(token);
  await AsyncStorage.removeItem(PUSH_TOKEN_KEY);
}
