import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { CameraView, useCameraPermissions, useMicrophonePermissions } from "expo-camera";
import { useLocalSearchParams, useRouter } from "expo-router";
import { addSentiment, addVlog, newId } from "../lib/db";
import { moodOf } from "../lib/moods";
import { getLocation, logGps, persistVlog, syncAll } from "../lib/services";

export default function RecordScreen() {
  const router = useRouter();
  const { score } = useLocalSearchParams();
  const mood = moodOf(score);
  const cameraRef = useRef(null);
  const locationRef = useRef(null);
  const [camPerm, requestCam] = useCameraPermissions();
  const [micPerm, requestMic] = useMicrophonePermissions();
  const [ready, setReady] = useState(false);
  const [phase, setPhase] = useState("idle"); // idle | recording | saving

  // Start the GPS fix right away so it is ready by the time recording ends.
  useEffect(() => {
    locationRef.current = getLocation();
  }, []);

  if (!camPerm || !micPerm) return <View style={styles.center}><ActivityIndicator /></View>;

  if (!camPerm.granted || !micPerm.granted) {
    return (
      <View style={styles.center}>
        <Text style={styles.permText}>EmoGo needs camera and microphone access to record your 1-second vlog.</Text>
        <Pressable
          style={styles.permButton}
          onPress={async () => {
            if (!camPerm.granted) await requestCam();
            if (!micPerm.granted) await requestMic();
          }}
        >
          <Text style={styles.permButtonText}>Grant access</Text>
        </Pressable>
      </View>
    );
  }

  const save = async (videoUri) => {
    setPhase("saving");
    try {
      const recorded_at = new Date().toISOString();
      const pos = await locationRef.current;
      const lat = pos?.coords.latitude ?? null;
      const lng = pos?.coords.longitude ?? null;
      const uri = await persistVlog(videoUri);
      await addSentiment({ client_id: newId(), score: Number(score), recorded_at, latitude: lat, longitude: lng });
      await addVlog({ client_id: newId(), uri, recorded_at, latitude: lat, longitude: lng });
      if (pos) await logGps("checkin", pos);
      const { failed } = await syncAll();
      Alert.alert(
        "Check-in saved",
        failed ? "Saved on your phone. It will upload automatically when you're back online." : "Uploaded to the EmoGo server. Thank you!"
      );
      router.back();
    } catch (err) {
      setPhase("idle");
      Alert.alert("Could not save", String(err?.message ?? err));
    }
  };

  const record = async () => {
    if (!cameraRef.current || phase !== "idle") return;
    setPhase("recording");
    // maxDuration stops the clip after 1 s; the timer is a fallback for devices that ignore it.
    const fallback = setTimeout(() => cameraRef.current?.stopRecording(), 1300);
    try {
      const video = await cameraRef.current.recordAsync({ maxDuration: 1 });
      clearTimeout(fallback);
      if (!video?.uri) throw new Error("No video was recorded");
      await save(video.uri);
    } catch (err) {
      clearTimeout(fallback);
      setPhase("idle");
      Alert.alert("Recording failed", String(err?.message ?? err));
    }
  };

  return (
    <View style={styles.container}>
      <CameraView
        ref={cameraRef}
        style={StyleSheet.absoluteFill}
        facing="front"
        mode="video"
        videoQuality="480p"
        onCameraReady={() => setReady(true)}
      />
      <View style={styles.top}>
        <Text style={styles.moodText}>
          {mood ? `${mood.face}  ${mood.label}` : ""}
        </Text>
      </View>
      <View style={styles.bottom}>
        <Text style={styles.status}>
          {phase === "recording" ? "Recording…" : phase === "saving" ? "Saving…" : ready ? "Tap to record 1 second" : "Starting camera…"}
        </Text>
        <Pressable
          onPress={record}
          disabled={!ready || phase !== "idle"}
          style={[styles.shutter, phase === "recording" && styles.shutterActive, (!ready || phase === "saving") && { opacity: 0.4 }]}
        >
          {phase === "saving" ? <ActivityIndicator color="#fff" /> : <View style={styles.shutterInner} />}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#000" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  permText: { fontSize: 16, textAlign: "center", marginBottom: 16 },
  permButton: { backgroundColor: "#2f6fde", paddingHorizontal: 20, paddingVertical: 12, borderRadius: 10 },
  permButtonText: { color: "#fff", fontWeight: "700", fontSize: 16 },
  top: { position: "absolute", top: 20, left: 0, right: 0, alignItems: "center" },
  moodText: {
    color: "#fff", fontSize: 20, fontWeight: "700", backgroundColor: "#0008",
    paddingHorizontal: 14, paddingVertical: 6, borderRadius: 20, overflow: "hidden",
  },
  bottom: { position: "absolute", bottom: 48, left: 0, right: 0, alignItems: "center" },
  status: { color: "#fff", fontSize: 16, marginBottom: 14, fontWeight: "600", textShadowColor: "#000", textShadowRadius: 4 },
  shutter: {
    width: 78, height: 78, borderRadius: 39, borderWidth: 5, borderColor: "#fff",
    alignItems: "center", justifyContent: "center",
  },
  shutterActive: { borderColor: "#e0362c" },
  shutterInner: { width: 56, height: 56, borderRadius: 28, backgroundColor: "#e0362c" },
});
