import { Tabs } from "expo-router";

import { BottomNav } from "@/components/layout/BottomNav";
import { SetupPromptHost } from "@/components/shell/SetupPromptHost";
import { RouteErrorFallback } from "@/observability/sentry";

/**
 * Wraps every CHILD screen (not this layout) in the bilingual fallback, so a
 * render throw shows "something went wrong" + retry / back to home with the
 * tab bar still alive — instead of a dead white screen after the red box is
 * dismissed. Screen scope: the broken tab keeps its fallback until "try again".
 */
export const unstable_settings = { screenErrorBoundary: RouteErrorFallback };

/**
 * The boundary for THIS layout: the Tabs, BottomNav and nested layouts
 * (settings/_layout.tsx is a layout, not a screen, so the per-screen wrapper
 * above does not cover it). expo-router wraps this file's component in
 * `<Try catch={ErrorBoundary}>`; the fallback then replaces the Tabs, so it
 * is the layout-scope variant whose "back to home" also remounts them.
 */
export { LayoutErrorFallback as ErrorBoundary } from "@/observability/sentry";

/**
 * The tab bar is the web's MobileBottomNav, not a stock one: seven items with
 * Arabic labels under Phosphor glyphs and an accent underline on the active
 * tab, none of which survives the platform default.
 *
 * The first seven screens are the bar, in the order it reads right-to-left:
 * لوحة · المخزن · المبيعات · إضافة صنف · المشتريات · إحصائيات · المزيد.
 *
 * The rest are the More-sheet destinations. They are declared here so the
 * navigator knows them and `router.push("/customers")` resolves, but BottomNav
 * renders only its own seven, so they never appear as tabs.
 */
export default function AppLayout() {
  return (
    <>
      <Tabs
        tabBar={(props) => <BottomNav {...props} />}
        // Detail routes (sales/[id], inventory/[id], customers/[phone], …) are
        // sibling tabs, so the default "firstRoute" made every back link land
        // on Home. "history" pops to the screen the user actually came from.
        backBehavior="history"
        screenOptions={{
          headerShown: false,
          // The custom BottomNav draws its own curved background (hump + raised
          // FAB). Transparent so our SVG shape is the only visible surface;
          // borderTopWidth + elevation zeroed to kill the default hairline /
          // Android shadow that would cut a straight line across the whole
          // screen width through the curved shoulders.
          tabBarStyle: {
            backgroundColor: "transparent",
            borderTopWidth: 0,
            elevation: 0,
          },
        }}
      >
        <Tabs.Screen name="index" />
        <Tabs.Screen name="inventory" />
        <Tabs.Screen name="sales" />
        <Tabs.Screen name="add-product" />
        <Tabs.Screen name="purchases" />
        <Tabs.Screen name="insights" />
        <Tabs.Screen name="more" />

        <Tabs.Screen name="tasks" />
        <Tabs.Screen name="customers" />
        {/* Digital collections inbox (doc 15 spec 08) — reached from More. */}
        <Tabs.Screen name="collections" />
        <Tabs.Screen name="expenses" />
        <Tabs.Screen name="suppliers" />
        <Tabs.Screen name="returns" />
        <Tabs.Screen name="team" />
        <Tabs.Screen name="activity" />
        <Tabs.Screen name="leave" />
        <Tabs.Screen name="whatsapp" />
        <Tabs.Screen name="settings" />
        <Tabs.Screen name="onboarding" />
        <Tabs.Screen name="billing" />
        <Tabs.Screen name="notifications" />
        <Tabs.Screen name="attendance" />
        <Tabs.Screen name="sync" />
        <Tabs.Screen name="ai-chat" />
      </Tabs>
      {/* First-time setup prompts (lib/setupPrompt), in the app's own popup style. */}
      <SetupPromptHost />
    </>
  );
}
