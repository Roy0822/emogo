// Backend sync, GPS, vlog storage and reminder notifications.
import Constants from "expo-constants";
import * as Location from "expo-location";
import * as Notifications from "expo-notifications";
import { Directory, File, Paths, UploadType } from "expo-file-system";
import { Platform } from "react-native";
import { addGps, getDeviceId, markSynced, newId, pending } from "./db";

export const API_URL = (Constants.expoConfig?.extra?.apiUrl ?? "").replace(/\/$/, "");
export const REMINDER_TIMES = [
  { hour: 9, minute: 0 },
  { hour: 14, minute: 0 },
  { hour: 20, minute: 0 },
];

// ------------------------------------------------------------------ GPS

export async function getLocation() {
  try {
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== "granted") return null;
    const pos = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      new Promise((resolve) => setTimeout(() => resolve(null), 15000)),
    ]);
    return pos ?? (await Location.getLastKnownPositionAsync());
  } catch {
    return null;
  }
}

/** Take a GPS fix and store it locally as a passive GPS record. */
export async function logGps(source, pos) {
  const p = pos ?? (await getLocation());
  if (!p) return null;
  await addGps({
    client_id: newId(),
    latitude: p.coords.latitude,
    longitude: p.coords.longitude,
    accuracy: p.coords.accuracy,
    source,
    recorded_at: new Date().toISOString(),
  });
  return p;
}

// ------------------------------------------------------------------ vlog files

/** recordAsync writes to the cache dir; move the clip somewhere permanent. */
export async function persistVlog(cacheUri) {
  const dir = new Directory(Paths.document, "vlogs");
  dir.create({ idempotent: true, intermediates: true });
  const file = new File(cacheUri);
  const ext = cacheUri.split(".").pop() || "mp4";
  const dest = new File(dir, `${newId()}.${ext}`);
  await file.move(dest);
  return dest.uri;
}

function deleteLocalFile(uri) {
  try {
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {}
}

// ------------------------------------------------------------------ sync

async function postJson(path, body) {
  const res = await fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
}

// The global fetch in Expo SDK 58 (expo/fetch) does not accept React Native's
// `{ uri }` FormData entries, so the video is sent with expo-file-system's
// native multipart uploader instead.
async function postVlog(v, device_id) {
  const file = new File(v.uri);
  if (!file.exists) return; // clip already gone; nothing to upload
  const ext = (v.uri.split(".").pop() || "mp4").toLowerCase();
  const mimeType = ext === "mov" ? "video/quicktime" : "video/mp4";
  const parameters = {
    client_id: v.client_id,
    device_id,
    recorded_at: v.recorded_at,
    duration_sec: "1",
  };
  if (v.latitude != null) parameters.latitude = String(v.latitude);
  if (v.longitude != null) parameters.longitude = String(v.longitude);

  const res = await file.upload(`${API_URL}/api/vlogs`, {
    httpMethod: "POST",
    uploadType: UploadType.MULTIPART,
    fieldName: "file",
    mimeType,
    parameters,
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`/api/vlogs -> HTTP ${res.status} ${String(res.body).slice(0, 200)}`);
  }
}

let syncing = null;

/** Upload everything not yet synced. Safe to call often; uploads are idempotent. */
export function syncAll() {
  if (syncing) return syncing;
  syncing = (async () => {
    const device_id = await getDeviceId();
    let uploaded = 0;
    let failed = 0;
    const run = async (table, upload) => {
      for (const row of await pending(table)) {
        try {
          await upload(row);
          await markSynced(table, row.client_id);
          uploaded++;
        } catch (err) {
          console.warn("sync failed", table, err?.message);
          failed++;
        }
      }
    };
    await run("sentiments", (r) =>
      postJson("/api/sentiments", {
        client_id: r.client_id, device_id, score: r.score, recorded_at: r.recorded_at,
        latitude: r.latitude, longitude: r.longitude,
      })
    );
    await run("gps", (r) =>
      postJson("/api/gps", {
        client_id: r.client_id, device_id, latitude: r.latitude, longitude: r.longitude,
        accuracy: r.accuracy, source: r.source, recorded_at: r.recorded_at,
      })
    );
    await run("vlogs", async (r) => {
      await postVlog(r, device_id);
      deleteLocalFile(r.uri);
    });
    return { uploaded, failed };
  })().finally(() => {
    syncing = null;
  });
  return syncing;
}

// ------------------------------------------------------------------ reminders

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

/** Schedule the three daily check-in reminders (idempotent). */
export async function scheduleReminders() {
  try {
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("reminders", {
        name: "Check-in reminders",
        importance: Notifications.AndroidImportance.HIGH,
      });
    }
    const { status } = await Notifications.requestPermissionsAsync();
    if (status !== "granted") return false;
    await Notifications.cancelAllScheduledNotificationsAsync();
    for (const t of REMINDER_TIMES) {
      await Notifications.scheduleNotificationAsync({
        content: { title: "EmoGo check-in", body: "How are you feeling right now? Take 10 seconds to check in." },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DAILY,
          hour: t.hour,
          minute: t.minute,
          channelId: "reminders",
        },
      });
    }
    return true;
  } catch (err) {
    console.warn("scheduleReminders failed", err?.message);
    return false;
  }
}
