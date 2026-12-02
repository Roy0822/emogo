import { Text } from "react-native";
import { Tabs } from "expo-router";

const icon = (emoji) => ({ focused }) => <Text style={{ fontSize: 20, opacity: focused ? 1 : 0.5 }}>{emoji}</Text>;

export default function TabsLayout() {
  return (
    <Tabs screenOptions={{ tabBarActiveTintColor: "#2f6fde" }}>
      <Tabs.Screen name="index" options={{ title: "Check in", tabBarIcon: icon("😊") }} />
      <Tabs.Screen name="history" options={{ title: "History", tabBarIcon: icon("🗂️") }} />
      <Tabs.Screen name="settings" options={{ title: "Settings", tabBarIcon: icon("⚙️") }} />
    </Tabs>
  );
}
