import assert from "node:assert/strict";
import test from "node:test";
import { checkOAuth } from "./check-oauth.mjs";

const origin = "https://app.example.test";
const start = `${origin}/api/auth/oauth/google/start`;
const callback = `${origin}/api/oauth2-redirect`;

test("checks the start response uses the exact callback and a cookie scoped to that path", async (t) => {
  const cases = [
    { path: "/api/oauth2-redirect", redirect: callback, want: [] },
    { path: "/", redirect: callback, want: ["cookie __pbauth_oauth_state expected Path=/api/oauth2-redirect"] },
    { path: "/api/oauth2-redirect", redirect: `${origin}/sign-in`, want: [`start(/) expected redirect_uri ${callback}`] },
    { path: "/api/oauth2-redirect", want: [`start(/) expected redirect_uri ${callback}`] },
  ];

  for (const { path, redirect, want } of cases) {
    t.mock.method(globalThis, "fetch", async (url) => {
      if (url.pathname !== new URL(start).pathname) return new Response(null, { status: 400 });
      const location = new URL("https://provider.example.test/authorize");
      location.searchParams.set("state", "pbauth_test");
      location.searchParams.set("code_challenge", "fixture");
      location.searchParams.set("code_challenge_method", "S256");
      if (redirect) location.searchParams.set("redirect_uri", redirect);
      const headers = new Headers({ location: location.href, "Cache-Control": "no-store" });
      headers.append("Set-Cookie", `__pbauth_oauth_state=mock; Path=${path}; Max-Age=600; HttpOnly; Secure; SameSite=Lax`);
      headers.append("Set-Cookie", "appearance=system; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax");
      return new Response(null, { status: 302, headers });
    });
    const result = await checkOAuth({ start, callback });
    assert.deepEqual(result.probes.find(({ id }) => id === "start-and-locales").problems, want);
    t.mock.restoreAll();
  }
});
