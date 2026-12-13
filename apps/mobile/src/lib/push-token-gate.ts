/**
 * Gate for expo-notifications' addPushTokenListener (PushRegistrar).
 *
 * iOS calls didRegisterForRemoteNotifications on EVERY
 * registerForRemoteNotifications(), and expo forwards each call to the token
 * listener. A listener that re-mints on every event (minting registers again)
 * feeds itself forever — so re-mint only for a NEW device token, and never
 * while a mint is already running.
 */
export function shouldRemintForDeviceToken(
  incoming: string,
  last: string | null,
  inFlight: boolean,
): boolean {
  if (inFlight) return false;
  return incoming !== last;
}
