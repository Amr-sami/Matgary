import { useRef } from "react";

import { createSingleFlight, type SingleFlight } from "@/lib/single-flight";

/**
 * `const once = useSingleFlight();`
 * `onPress={() => void once(() => mutation.mutateAsync())}`
 * — see lib/single-flight.ts. Pair it with `loading={mutation.isPending}`.
 */
export function useSingleFlight(): SingleFlight {
  const ref = useRef<ReturnType<typeof createSingleFlight> | null>(null);
  if (!ref.current) ref.current = createSingleFlight();
  return ref.current;
}
