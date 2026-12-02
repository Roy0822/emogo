import { useCallback, useState } from "react";
import { Alert, FlatList, Pressable, RefreshControl, StyleSheet, Text, View, useColorScheme } from "react-native";
import { useFocusEffect } from "expo-router";
import { counts, recentHistory } from "../../lib/db";
import { moodOf } from "../../lib/moods";
import { syncAll } from "../../lib/services";

const KIND = { sentiment: "Mood", vlog: "Vlog", gps: "GPS" };

export default function HistoryScreen() {
  const dark = useColorScheme() === "dark";
  const [rows, setRows] = useState([]);
  const [stats, setStats] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setRows(await recentHistory(100));
    setStats(await counts());
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const sync = async () => {
    setBusy(true);
    try {
      const { uploaded, failed } = await syncAll();
      Alert.alert("Sync finished", `${uploaded} uploaded${failed ? `, ${failed} still waiting (offline?)` : ""}.`);
    } finally {
      setBusy(false);
      load();
    }
  };

  const ink = dark ? "#e7eaee" : "#1d2330";
  const muted = dark ? "#9aa3ae" : "#6b7280";
  const card = dark ? "#1a1f26" : "#fff";
  const pendingTotal = stats ? stats.sentiments.pending + stats.vlogs.pending + stats.gps.pending : 0;

  return (
    <View style={{ flex: 1, backgroundColor: dark ? "#111418" : "#f6f7f9" }}>
      <View style={[styles.summary, { backgroundColor: card }]}>
        {stats &&
          [["Moods", stats.sentiments], ["Vlogs", stats.vlogs], ["GPS", stats.gps]].map(([name, s]) => (
            <View key={name} style={styles.stat}>
              <Text style={[styles.statNum, { color: ink }]}>{s.total}</Text>
              <Text style={{ color: muted, fontSize: 12 }}>{name}</Text>
            </View>
          ))}
        <Pressable onPress={sync} disabled={busy} style={[styles.syncBtn, busy && { opacity: 0.5 }]}>
          <Text style={styles.syncText}>{busy ? "Syncing…" : pendingTotal ? `Sync (${pendingTotal})` : "Sync"}</Text>
        </Pressable>
      </View>
      <FlatList
        data={rows}
        keyExtractor={(r) => r.kind + r.client_id}
        refreshControl={<RefreshControl refreshing={false} onRefresh={load} />}
        ListEmptyComponent={<Text style={[styles.empty, { color: muted }]}>No check-ins yet.</Text>}
        renderItem={({ item }) => {
          const m = item.kind === "sentiment" ? moodOf(item.detail) : null;
          return (
            <View style={[styles.row, { borderColor: dark ? "#2a313b" : "#e5e7eb" }]}>
              <Text style={[styles.kind, { color: ink }]}>{KIND[item.kind]}</Text>
              <Text style={{ flex: 1, color: ink }}>
                {m ? `${m.face} ${m.label}` : item.kind === "vlog" ? "🎥 1-second clip" : `📍 ${item.detail}`}
              </Text>
              <View style={{ alignItems: "flex-end" }}>
                <Text style={{ color: muted, fontSize: 12 }}>{new Date(item.recorded_at).toLocaleString()}</Text>
                <Text style={{ fontSize: 12, color: item.synced ? "#22a34a" : "#f08a24" }}>
                  {item.synced ? "uploaded" : "waiting"}
                </Text>
              </View>
            </View>
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  summary: { flexDirection: "row", alignItems: "center", padding: 14, margin: 12, borderRadius: 12 },
  stat: { alignItems: "center", marginRight: 22 },
  statNum: { fontSize: 22, fontWeight: "700" },
  syncBtn: { marginLeft: "auto", backgroundColor: "#2f6fde", paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10 },
  syncText: { color: "#fff", fontWeight: "700" },
  row: { flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  kind: { width: 52, fontWeight: "700", fontSize: 13 },
  empty: { textAlign: "center", marginTop: 40 },
});
