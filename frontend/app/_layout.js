import { useEffect } from "react";
import { AppState } from "react-native";
import { Stack } from "expo-router";
import { getDb } from "../lib/db";
import { logGps, scheduleReminders, syncAll } from "../lib/services";

export default function RootLayout() {
  useEffect(() => {
    // On launch: open the local DB, set up the 3 daily reminders, log a
    // passive GPS fix, and push anything still waiting to the backend.
    const onOpen = async () => {
      await getDb();
      await logGps("app_open");
      await syncAll();
    };
    scheduleReminders();
    onOpen();
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") onOpen();
    });
    return () => sub.remove();
  }, []);

  return (
    <Stack>
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="record" options={{ title: "Record 1-second vlog", presentation: "fullScreenModal" }} />
    </Stack>
  );
}
