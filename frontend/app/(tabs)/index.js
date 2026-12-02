import { useCallback, useState } from "react";
import { Pressable, StyleSheet, Text, View, useColorScheme } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { getDb } from "../../lib/db";
import { MOODS } from "../../lib/moods";
import { REMINDER_TIMES } from "../../lib/services";


const pad = (n) => String(n).padStart(2, "0");

export default function CheckInScreen() {
  const router = useRouter();
  const dark = useColorScheme() === "dark";
  const [score, setScore] = useState(null);
  const [today, setToday] = useState(0);

  useFocusEffect(
    useCallback(() => {
      setScore(null);
      (async () => {
        const db = await getDb();
        const start = new Date();
        start.setHours(0, 0, 0, 0);
        const row = await db.getFirstAsync(
          "SELECT COUNT(*) AS n FROM sentiments WHERE recorded_at >= ?",
          start.toISOString()
        );
        setToday(row?.n ?? 0);
      })();
    }, [])
  );

  const ink = dark ? "#e7eaee" : "#1d2330";
  const muted = dark ? "#9aa3ae" : "#6b7280";

  return (
    <View style={[styles.container, { backgroundColor: dark ? "#111418" : "#f6f7f9" }]}>
      <Text style={[styles.title, { color: ink }]}>How are you feeling right now?</Text>
      <Text style={[styles.sub, { color: muted }]}>
        Check-ins today: {today} / 3 · Reminders at{" "}
        {REMINDER_TIMES.map((t) => `${pad(t.hour)}:${pad(t.minute)}`).join(", ")}
      </Text>

      <View style={styles.faces}>
        {MOODS.map((m) => {
          const selected = score === m.score;
          return (
            <Pressable
              key={m.score}
              onPress={() => setScore(m.score)}
              style={[styles.face, selected && { borderColor: m.color, backgroundColor: m.color + "22" }]}
              accessibilityLabel={m.label}
            >
              <Text style={styles.emoji}>{m.face}</Text>
              <Text style={[styles.faceLabel, { color: selected ? m.color : muted }]}>{m.label}</Text>
            </Pressable>
          );
        })}
      </View>
      <View style={styles.bar}>
        {MOODS.map((m) => (
          <View key={m.score} style={{ flex: 1, backgroundColor: m.color }} />
        ))}
      </View>

      <Pressable
        disabled={score == null}
        onPress={() => router.push({ pathname: "/record", params: { score: String(score) } })}
        style={[styles.button, score == null && styles.buttonDisabled]}
      >
        <Text style={styles.buttonText}>Next: record a 1-second vlog →</Text>
      </Pressable>
      <Text style={[styles.hint, { color: muted }]}>
        Your mood, a 1-second video and your GPS location are saved together and uploaded to the EmoGo server.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 20, justifyContent: "center" },
  title: { fontSize: 24, fontWeight: "700", textAlign: "center" },
  sub: { fontSize: 13, textAlign: "center", marginTop: 8 },
  faces: { flexDirection: "row", justifyContent: "space-between", marginTop: 32 },
  face: {
    flex: 1, alignItems: "center", paddingVertical: 10, marginHorizontal: 3,
    borderRadius: 14, borderWidth: 2, borderColor: "transparent",
  },
  emoji: { fontSize: 38 },
  faceLabel: { fontSize: 11, marginTop: 4, fontWeight: "600" },
  bar: { flexDirection: "row", height: 8, borderRadius: 4, overflow: "hidden", marginTop: 12, marginHorizontal: 6 },
  button: { marginTop: 36, backgroundColor: "#2f6fde", borderRadius: 12, paddingVertical: 16, alignItems: "center" },
  buttonDisabled: { opacity: 0.4 },
  buttonText: { color: "#fff", fontSize: 17, fontWeight: "700" },
  hint: { fontSize: 12, textAlign: "center", marginTop: 14, lineHeight: 18 },
});
