import { normalizePrefix } from "../oauth/prefix";

/** Tokens issued for an approved device request. `refresh_token` is present when the client may refresh. */
export type DeviceTokens = {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope: string;
  resource: string;
  /** Claims from `/oauth/userinfo` when `userInfo` was requested. */
  userinfo?: Record<string, unknown>;
};

export type DeviceCode = {
  userCode: string;
  verificationUri: string;
  /** Opens the page with the code filled in. The user still confirms it. */
  verificationUriComplete: string;
  expiresIn: number;
};

export type DeviceSignInOptions = {
  /** Origin of the pbauth OAuth server, for example `https://login.example.com`. */
  issuer: string;
  clientId: string;
  scope?: string;
  /** Names this device on the approval page and in the user's connected apps. */
  label?: string;
  routePrefix?: string;
  /** Also reads the account from `/oauth/userinfo`. Needs `EnableUserInfo` and the `openid` scope. */
  userInfo?: boolean;
  /** Shows the code, and usually opens `verificationUri`. Polling starts once it settles. */
  onCode: (code: DeviceCode) => void | Promise<void>;
  signal?: AbortSignal;
};

/**
 * `code` is the OAuth error, such as `access_denied` or `expired_token`. `unavailable` means the request could not be
 * started and `aborted` that the signal ended it.
 */
export class DeviceSignInError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "DeviceSignInError";
    this.code = code;
  }
}

const GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
// A connection that died while the app was suspended can hang without an error.
const REQUEST_TIMEOUT_MS = 15_000;

type Reply = { status: number; body: Record<string, unknown> };

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
  });
}

/**
 * signInWithDevice runs the RFC 8628 device flow against a pbauth server and resolves with the issued tokens.
 *
 * A dropped connection never ends the sign-in. Phones suspend the app while the browser is in front, and the server
 * repeats the tokens when only their response was lost, so polling continues until approval, denial or expiry.
 */
export async function signInWithDevice(options: DeviceSignInOptions): Promise<DeviceTokens> {
  const { clientId, scope, label, signal, onCode } = options;
  const base = options.issuer.replace(/\/+$/, "") + normalizePrefix(options.routePrefix);

  /** Resolves `null` when the response was lost or the server is temporarily unable to answer. */
  async function request(path: string, init: RequestInit): Promise<Reply | null> {
    let status: number;
    let text: string;
    // React Native has neither AbortSignal.any nor AbortSignal.timeout.
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timer = setTimeout(abort, REQUEST_TIMEOUT_MS);
    signal?.addEventListener("abort", abort);
    try {
      const response = await fetch(base + path, {
        ...init,
        credentials: "omit",
        redirect: "error",
        signal: controller.signal,
      });
      status = response.status;
      text = await response.text();
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
    if (status >= 500 || status === 429) return null;
    try {
      return { status, body: JSON.parse(text) as Reply["body"] };
    } catch {
      // A proxy or captive portal answered, so a 200 without JSON carries no tokens.
      return status === 200 ? null : { status, body: {} };
    }
  }

  const form = (params: Record<string, string>): RequestInit => ({
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...params, client_id: clientId }).toString(),
  });

  function throwIfAborted() {
    if (signal?.aborted) throw new DeviceSignInError("aborted", "Sign-in was cancelled.");
  }

  function failure({ body }: Reply): DeviceSignInError {
    const code = typeof body.error === "string" ? body.error : "server_error";
    const description = typeof body.error_description === "string" ? body.error_description : "";
    return new DeviceSignInError(code, description || "Sign-in was not completed.");
  }

  throwIfAborted();
  const started = await request(
    "/device_authorization",
    form({ ...(scope ? { scope } : {}), ...(label ? { label } : {}) }),
  );
  throwIfAborted();
  if (!started) throw new DeviceSignInError("unavailable", "Could not reach the sign-in server.");
  if (started.status !== 200) throw failure(started);
  const device = started.body as {
    device_code: string;
    user_code: string;
    verification_uri: string;
    verification_uri_complete: string;
    expires_in: number;
    interval: number;
  };

  let deadline = Date.now() + device.expires_in * 1000;
  let interval = device.interval * 1000;
  await Promise.race([
    new Promise((resolve) => signal?.addEventListener("abort", resolve, { once: true })),
    onCode({
      userCode: device.user_code,
      verificationUri: device.verification_uri,
      verificationUriComplete: device.verification_uri_complete,
      expiresIn: device.expires_in,
    }),
  ]);

  /** Repeats a request until the server answers it. */
  async function settle(path: string, init: RequestInit): Promise<Reply["body"]> {
    while (true) {
      throwIfAborted();
      if (Date.now() >= deadline) throw new DeviceSignInError("expired_token", "The sign-in code expired.");
      const reply = await request(path, init);
      if (reply?.status === 200) return reply.body;
      if (reply?.body.error === "slow_down") interval += 5000;
      else if (reply && reply.body.error !== "authorization_pending") throw failure(reply);
      await wait(interval, signal);
    }
  }

  await wait(interval, signal);
  const tokens = (await settle(
    "/token",
    form({ grant_type: GRANT_TYPE, device_code: device.device_code }),
  )) as DeviceTokens;
  if (options.userInfo) {
    // The tokens outlive the code, so a late approval still gets time to read the account.
    deadline = Date.now() + device.expires_in * 1000;
    tokens.userinfo = await settle("/userinfo", { headers: { Authorization: `Bearer ${tokens.access_token}` } });
  }
  throwIfAborted();
  return tokens;
}
