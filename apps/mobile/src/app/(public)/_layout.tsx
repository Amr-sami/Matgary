import { Stack } from "expo-router";

/**
 * The welcome screen is where a signed-out user lands — on cold start and
 * whenever Stack.Protected sends them here after sign-out.
 */
export const unstable_settings = {
  anchor: "welcome",
};

export default function PublicLayout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
