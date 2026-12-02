import { useEffect, useState } from "react";
import { Alert, Linking, Pressable, ScrollView, StyleSheet, Text, View, useColorScheme } from "react-native";
import { getDeviceId } from "../../lib/db";
import { API_URL, REMINDER_TIMES, logGps, scheduleReminders, syncAll } from "../../lib/services";

const pad = (n) => String(n).padStart(2, "0");

export default function SettingsScreen() {
  const dark = useColorScheme() === "dark";
  const [deviceId, setDeviceId] = useState("");
  const [server, setServer] = useState("checking…");

  useEffect(() => {
    getDeviceId().then(setDeviceId);
    fetch(`${API_URL}/health`)
      .then((r) => setServer(r.ok ? "online" : `error ${r.status}`))
      .catch(() => setServer("unreachable (the free server may take ~1 min to wake up)"));
  }, []);

  const ink = dark ? "#e7eaee" : "#1d2330";
  const muted = dark ? "#9aa3ae" : "#6b7280";
  const card = { backgroundColor: dark ? "#1a1f26" : "#fff" };

  const Row = ({ label, value }) => (
    <View style={styles.row}>
      <Text style={{ color: muted, fontSize: 13 }}>{label}</Text>
      <Text style={{ color: ink, fontSize: 15, marginTop: 2 }} selectable>{value}</Text>
    </View>
  );
  const Button = ({ title, onPress }) => (
    <Pressable onPress={onPress} style={styles.button}>
      <Text style={styles.buttonText}>{title}</Text>
    </Pressable>
  );

  return (
    <ScrollView style={{ backgroundColor: dark ? "#111418" : "#f6f7f9" }} contentContainerStyle={{ padding: 12 }}>
      <View style={[styles.card, card]}>
        <Row label="Server" value={API_URL} />
        <Row label="Server status" value={server} />
        <Row label="Device ID" value={deviceId} />
        <Row label="Daily reminders" value={REMINDER_TIMES.map((t) => `${pad(t.hour)}:${pad(t.minute)}`).join(" · ")} />
      </View>
      <Button title="Open data export page" onPress={() => Linking.openURL(`${API_URL}/export`)} />
      <Button
        title="Re-schedule reminders"
        onPress={async () => Alert.alert(await scheduleReminders() ? "Reminders scheduled" : "Notifications are not allowed")}
      />
      <Button
        title="Log my GPS location now"
        onPress={async () => {
          const p = await logGps("manual");
          if (!p) return Alert.alert("Location unavailable", "Check that location permission is on.");
          await syncAll();
          Alert.alert("Location saved", `${p.coords.latitude.toFixed(5)}, ${p.coords.longitude.toFixed(5)}`);
        }}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 12, paddingHorizontal: 16, paddingVertical: 6, marginBottom: 12 },
  row: { paddingVertical: 10 },
  button: { backgroundColor: "#2f6fde", borderRadius: 10, paddingVertical: 14, alignItems: "center", marginBottom: 10 },
  buttonText: { color: "#fff", fontWeight: "700", fontSize: 15 },
});
