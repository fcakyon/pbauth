import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { signInWithDevice } from "../index";

const TOKENS = { access_token: "at", refresh_token: "rt", expires_in: 3600, scope: "openid", resource: "https://login.example.com/connect" };

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function signIn(polls: Array<Response | Error | "hang">, signal?: AbortSignal) {
  const started = Response.json({
    device_code: "device",
    user_code: "ABCDE-FGHIJ",
    verification_uri: "https://login.example.com/activate",
    verification_uri_complete: "https://login.example.com/activate#user_code=ABCDE-FGHIJ",
    expires_in: 600,
    interval: 5,
  });
  const replies = [started, ...polls];
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const reply = replies.shift();
    if (reply === "hang") return new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", reject));
    if (!reply || reply instanceof Error) throw reply ?? new Error("Unexpected request");
    return reply;
  });
  vi.stubGlobal("fetch", fetch);
  const onCode = vi.fn();
  const result = signInWithDevice({ issuer: "https://login.example.com/", clientId: "console", scope: "openid", userInfo: true, onCode, signal });
  // Tests advance the clock before they read the result.
  result.catch(() => undefined);
  return { fetch, onCode, result };
}

const error = (code: string) => Response.json({ error: code }, { status: 400 });

it("keeps polling through lost connections and outages until the tokens arrive", async () => {
  const { fetch, onCode, result } = signIn([
    error("authorization_pending"),
    new TypeError("The network connection was lost."),
    new Response("<html>", { status: 502 }),
    new Response("<html>"),
    "hang",
    Response.json(TOKENS),
    new TypeError("The network connection was lost."),
    Response.json({ sub: "user" }),
  ]);
  await vi.advanceTimersByTimeAsync(50_000);
  expect(await result).toEqual({ ...TOKENS, userinfo: { sub: "user" } });
  expect(onCode).toHaveBeenCalledExactlyOnceWith({
    userCode: "ABCDE-FGHIJ",
    verificationUri: "https://login.example.com/activate",
    verificationUriComplete: "https://login.example.com/activate#user_code=ABCDE-FGHIJ",
    expiresIn: 600,
  });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "https://login.example.com/oauth/device_authorization",
    ...Array(6).fill("https://login.example.com/oauth/token"),
    ...Array(2).fill("https://login.example.com/oauth/userinfo"),
  ]);
});

it("adds five seconds to every later wait on slow_down", async () => {
  const { fetch, result } = signIn([error("slow_down"), Response.json(TOKENS), Response.json({ sub: "user" })]);
  await vi.advanceTimersByTimeAsync(14_999);
  expect(fetch).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(await result).toMatchObject(TOKENS);
});

it.each([
  ["access_denied", error("access_denied")],
  ["server_error", new Response("<html>", { status: 403 })],
])("stops on %s", async (code, reply) => {
  const { result } = signIn([reply]);
  await vi.advanceTimersByTimeAsync(5_000);
  await expect(result).rejects.toMatchObject({ name: "DeviceSignInError", code });
});

it("stops when the code expires or the signal aborts", async () => {
  const offline = signIn([]);
  await vi.advanceTimersByTimeAsync(600_000);
  await expect(offline.result).rejects.toMatchObject({ code: "expired_token" });

  const lastPoll = signIn([...Array.from({ length: 118 }, () => error("authorization_pending")), Response.json(TOKENS), new TypeError("lost"), Response.json({ sub: "user" })]);
  await vi.advanceTimersByTimeAsync(605_000);
  expect(await lastPoll.result).toMatchObject({ userinfo: { sub: "user" } });

  const controller = new AbortController();
  const cancelled = signIn([], controller.signal);
  await vi.advanceTimersByTimeAsync(1_000);
  controller.abort();
  await expect(cancelled.result).rejects.toMatchObject({ code: "aborted" });
  expect(cancelled.fetch).toHaveBeenCalledTimes(1);
});
