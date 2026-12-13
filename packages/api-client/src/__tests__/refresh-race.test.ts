import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiClient, type AuthTokens, type TokenStore } from "../http";

// A store whose reads are slow, like the iOS keychain: the value is captured
// when get() is called but handed back only later.
function slowStore(initial: AuthTokens): TokenStore & { value: AuthTokens | null } {
  const s = {
    value: initial as AuthTokens | null,
    async get() {
      const snap = s.value;
      await new Promise((r) => setTimeout(r, 30));
      return snap;
    },
    async set(t: AuthTokens) {
      s.value = t;
    },
    async clear() {
      s.value = null;
    },
  };
  return s;
}

test("a request that read the old token while a refresh finished does not refresh twice", async () => {
  const store = slowStore({ accessToken: "a0", refreshToken: "r0", expiresAt: Date.now() - 1000 });
  const used: string[] = [];
  let n = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: { body?: string }) => {
    if (String(url).endsWith("/api/v1/auth/refresh")) {
      const rt = JSON.parse(init.body ?? "{}").refreshToken as string;
      used.push(rt);
      if (used.filter((u) => u === rt).length > 1) {
        return new Response(JSON.stringify({ error: { code: "TOKEN_REUSE_DETECTED" } }), { status: 401 });
      }
      n++;
      return new Response(JSON.stringify({ accessToken: `a${n}`, refreshToken: `r${n}`, expiresIn: 900 }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    let lost = 0;
    const api = new ApiClient({ baseUrl: "https://x.test", tokens: store, onSessionLost: () => void lost++ });
    // A starts now; B's slow keychain read starts later and returns r0 after A rotated it.
    const a = api.request("/one");
    await new Promise((r) => setTimeout(r, 25));
    const b = api.request("/two");
    await Promise.all([a, b]);
    assert.deepEqual(used, ["r0"]);
    assert.equal(lost, 0);
    assert.equal(store.value?.refreshToken, "r1");
  } finally {
    globalThis.fetch = realFetch;
  }
});
