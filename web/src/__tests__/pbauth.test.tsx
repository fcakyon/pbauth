import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type PocketBase from "pocketbase";
import { ClientResponseError, type RecordAuthResponse } from "pocketbase";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../demo/App";
import {
  AuthCard,
  AuthFeaturePanel,
  AuthPage,
  createPBAuthClient,
  DEFAULT_PROOF_HEADER,
  formatMessage,
  LinkedAccounts,
  PBAuthProvider,
  PROVIDER_IDS,
  ProviderLogo,
  registerLocale,
  resolveLocale,
  SocialSignIn,
} from "../index";
import { ar, de, en, es, fr, tr } from "../i18n/locales";
import type { AccountsList, PBAuthClient, ProviderId, PublicMethods, RememberedLogin } from "../types";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

const AUTH: RecordAuthResponse = {
  token: "t",
  record: { id: "me", collectionId: "c", collectionName: "users", email: "ada@example.com" },
};

const METHODS: PublicMethods = {
  providers: { google: true, microsoft: true, github: true, apple: true, oidc: true, oidc2: true },
  email_password: true,
  signup: true,
  email_verification: true,
  password_reset: true,
};

const token = (claims: Record<string, unknown>) => `e30.${btoa(JSON.stringify(claims)).replace(/=+$/, "")}.sig`;

function fakeClient(over: Partial<PBAuthClient> = {}): PBAuthClient {
  return {
    currentUserId: () => "me",
    getMethods: vi.fn(async () => METHODS),
    signInWithProvider: vi.fn(async () => AUTH),
    signInWithEmail: vi.fn(async () => AUTH),
    signUpWithEmail: vi.fn(async () => AUTH.record),
    requestEmailVerification: vi.fn(async () => true),
    confirmEmailVerification: vi.fn(async () => true),
    requestPasswordReset: vi.fn(async () => true),
    confirmPasswordReset: vi.fn(async () => true),
    requestEmailVerificationOTP: vi.fn(async () => ({ otpId: "otp-verify-1" })),
    confirmEmailVerificationOTP: vi.fn(async () => AUTH),
    requestPasswordResetOTP: vi.fn(async () => ({ otpId: "otp-reset-1" })),
    confirmPasswordResetOTP: vi.fn(async () => AUTH),
    requestOTP: vi.fn(async () => ({ otpId: "otp-login-1" })),
    signInWithOTP: vi.fn(async () => AUTH),
    listConnectedAccounts: vi.fn(async () => ({ accounts: [], providers: {} })),
    proveSocialAccount: vi.fn(async (provider: ProviderId) => ({ proof: "p", owner: "", provider, email: "" })),
    connectSocialAccount: vi.fn(async () => AUTH),
    disconnectSocialAccount: vi.fn(async () => undefined),
    readRememberedLogin: () => null,
    saveRememberedLogin: vi.fn(),
    completeRedirect: vi.fn(async () => ({ kind: "none" }) as const),
    ...over,
  };
}

const remembering = (profile: RememberedLogin) => fakeClient({ readRememberedLogin: () => profile });

// stubLocation replaces window.location with a stub whose assign records same-tab navigations.
function stubLocation(path = "/signin") {
  const url = new URL(path, "http://localhost:3000");
  const assign = vi.fn();
  vi.stubGlobal("location", {
    href: url.href,
    origin: url.origin,
    pathname: url.pathname,
    search: url.search,
    hash: url.hash,
    assign,
  });
  const open = vi.fn();
  vi.stubGlobal("open", open);
  const visited = () => new URL(assign.mock.lastCall![0], url);
  return { assign, open, visited };
}

const here = () => `${location.pathname}${location.search}${location.hash}`;

const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("ProviderLogo", () => {
  const COLOR: Record<string, string[]> = {
    google: ["#4285F4", "#34A853", "#FBBC05", "#EA4335"],
    microsoft: ["#F25022", "#7FBA00", "#00A4EF", "#FFB900"],
    huggingface: ["#FFD21E", "#FF9D0B"],
  };
  const MONO: Record<string, { light: string; dark: string }> = {
    github: { light: "#181717", dark: "#FFFFFF" },
    apple: { light: "#000000", dark: "#FFFFFF" },
    chatgpt: { light: "#0D0D0D", dark: "#FFFFFF" },
  };
  const fills = (el: Element) => [...el.querySelectorAll("path")].map((p) => p.getAttribute("fill"));

  it.each(PROVIDER_IDS.flatMap((id) => (["light", "dark"] as const).map((theme) => [id, theme] as const)))(
    "draws %s for the %s theme",
    (id, theme) => {
      const { container } = render(<ProviderLogo provider={id} theme={theme} />);
      const svgs = container.querySelectorAll("svg");
      expect(svgs).toHaveLength(1);
      expect(svgs[0].getAttribute("viewBox")).toBeTruthy();
      if (COLOR[id]) expect(fills(svgs[0])).toEqual(expect.arrayContaining(COLOR[id]));
      else expect(new Set(fills(svgs[0]))).toEqual(new Set([MONO[id][theme]]));
    },
  );

  it("draws both mono variants for auto and leaves the choice to the theme tokens", () => {
    const { container } = render(<ProviderLogo provider="github" theme="auto" />);
    expect(container.querySelector("[data-pbauth-theme='auto']")).not.toBeNull();
    expect(fills(container.querySelector(".pbauth-logo__light")!)).toEqual(["#181717"]);
    expect(fills(container.querySelector(".pbauth-logo__dark")!)).toEqual(["#FFFFFF"]);
  });

  it("reads PocketBase names and draws ChatGPT in brand green on request", () => {
    const { container } = render(<ProviderLogo provider="oidc2" colorMode="brand" />);
    expect(container.querySelector(".pbauth-logo--chatgpt")).not.toBeNull();
    expect(fills(container)).toEqual(["#10A37F"]);
  });

  it("draws nothing for an unknown provider", () => {
    const { container } = render(<ProviderLogo provider="myspace" />);
    expect(container.innerHTML).toBe("");
  });
});

describe("SocialSignIn", () => {
  it("shows one labelled button for a single provider", () => {
    const onSelect = vi.fn();
    const { container } = render(<SocialSignIn providers={["google"]} onSelect={onSelect} />);
    expect(container.querySelector(".pbauth-social--labels")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    const label = screen.getByText("Continue with Google");
    expect(label.getAttribute("aria-hidden")).toBeNull();
    expect(onSelect).toHaveBeenCalledWith("google");
  });

  it.each([1, 2, 3, 4, 5, 6])("lays out %i providers in their compact single-row grid", (n) => {
    const { container } = render(
      <SocialSignIn providers={PROVIDER_IDS.slice(0, n)} layout="icons" onSelect={() => {}} />,
    );
    expect(container.querySelector(`.pbauth-social__grid[data-count='${n}']`)).not.toBeNull();
    expect(container.querySelector(n === 1 ? ".pbauth-social--labels" : ".pbauth-social--icons")).not.toBeNull();
    const labels = [...container.querySelectorAll(".pbauth-social__label")];
    const expectedLabels = n === 1 ? 1 : n <= 3 ? n : 0;
    expect(labels).toHaveLength(expectedLabels);
    if (n === 2 || n === 3) {
      expect(labels.every((el) => el.getAttribute("aria-hidden") === "true")).toBe(true);
      expect(labels.map((el) => el.textContent)).toEqual(
        n === 2 ? ["Google", "Microsoft"] : ["Google", "Microsoft", "GitHub"],
      );
      expect(screen.getByRole("button", { name: "Continue with Google" })).toBeTruthy();
    }
  });

  it("renders full labels for multiple providers when layout is labels", () => {
    const { container } = render(<SocialSignIn providers={["google", "github"]} layout="labels" onSelect={() => {}} />);
    expect(container.querySelector(".pbauth-social--labels")).not.toBeNull();
    expect([...container.querySelectorAll(".pbauth-social__label")].map((el) => el.textContent)).toEqual([
      "Continue with Google",
      "Continue with GitHub",
    ]);
  });

  it("shows six logo tiles side by side with accessible names", () => {
    const { container } = render(<SocialSignIn providers={PROVIDER_IDS} onSelect={() => {}} />);
    expect(container.querySelector(".pbauth-social--icons [data-count='6']")).not.toBeNull();
    const buttons = within(screen.getByRole("group", { name: "Sign in with" })).getAllByRole("button");
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Continue with Google",
      "Continue with Microsoft",
      "Continue with GitHub",
      "Continue with Apple",
      "Continue with Hugging Face",
      "Continue with ChatGPT",
    ]);
    expect(buttons.every((b) => b.title === b.getAttribute("aria-label"))).toBe(true);
    expect(container.querySelector(".pbauth-social__label")).toBeNull();
  });

  it("marks the pending provider busy and disables the rest or listed ones", () => {
    const { rerender } = render(<SocialSignIn providers={["google", "github"]} pending="github" onSelect={() => {}} />);
    expect(screen.getByRole("button", { name: "Continue with GitHub" }).getAttribute("aria-busy")).toBe("true");
    expect((screen.getByRole("button", { name: "Continue with Google" }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<SocialSignIn providers={["google", "github"]} disabled={["google"]} onSelect={() => {}} />);
    expect((screen.getByRole("button", { name: "Continue with Google" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Continue with GitHub" }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("AuthCard", () => {
  it("keeps the embedded sign-in region named and moves focus to the sign-up heading", async () => {
    render(
      <AuthCard
        client={fakeClient()}
        methods={METHODS}
        appearance="embedded"
        title={false}
        onAuthenticated={vi.fn()}
      />,
    );
    expect(screen.getByRole("region", { name: "Sign in" }).classList.contains("pbauth-card")).toBe(false);
    expect(screen.getByRole("heading", { name: "Sign in" }).classList.contains("pbauth-sr-only")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    const heading = screen.getByRole("heading", { name: "Create your account" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(heading.classList.contains("pbauth-sr-only")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Sign in" })));
  });

  it("fetches methods when none are given and signs in with identifier-first email", async () => {
    const client = fakeClient();
    const onAuthenticated = vi.fn();
    render(<AuthCard client={client} onAuthenticated={onAuthenticated} />);
    const emailInput = (await screen.findByLabelText("Email")) as HTMLInputElement;
    expect(client.getMethods).toHaveBeenCalledOnce();
    expect(screen.getAllByRole("button", { name: /^Continue with/ })).toHaveLength(6);
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(screen.queryByRole("button", { name: "Forgot password?" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign in with a one-time code" })).toBeNull();

    // Blank email stays on step 1.
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.queryByLabelText("Password")).toBeNull();

    type("Email", "ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    const pwInput = screen.getByLabelText("Password") as HTMLInputElement;
    expect(pwInput).toBe(document.activeElement);
    expect(screen.getByRole("button", { name: "Forgot password?" })).toBeTruthy();
    expect(emailInput.readOnly).toBe(false);
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
    type("Password", "correct horse");
    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(pwInput.type).toBe("text");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(onAuthenticated).toHaveBeenCalledWith(AUTH.record));
    expect(client.signInWithEmail).toHaveBeenCalledWith("ada@example.com", "correct horse");
  });

  it("opens straight on step 2 when initialEmail is provided", () => {
    render(
      <AuthCard
        client={fakeClient()}
        methods={METHODS}
        initialEmail="prefill@example.com"
        onAuthenticated={() => {}}
      />,
    );
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("prefill@example.com");
    expect(screen.getByLabelText("Password")).toBeTruthy();
  });

  it("explains a wrong password", async () => {
    const client = fakeClient({
      signInWithEmail: vi.fn(async () => {
        throw new ClientResponseError({ status: 400, response: { message: "Failed to authenticate." } });
      }),
    });
    render(<AuthCard client={client} methods={METHODS} onAuthenticated={() => {}} />);
    type("Email", "ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    type("Password", "nope nope");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/don’t match/);
  });

  it("starts provider sign-in straight from the press", async () => {
    const client = fakeClient();
    const onAuthenticated = vi.fn();
    render(<AuthCard client={client} methods={METHODS} onAuthenticated={onAuthenticated} />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with Hugging Face" }));
    expect(client.signInWithProvider).toHaveBeenCalledWith("huggingface", { returnTo: undefined });
    await waitFor(() => expect(onAuthenticated).toHaveBeenCalledWith(AUTH.record));
  });

  it("creates an account in link mode, then shows check your email with resend and back", async () => {
    const client = fakeClient();
    render(<AuthCard client={client} methods={{ ...METHODS, verification_mode: "link" }} onAuthenticated={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByRole("heading", { name: "Create your account" })).toBeTruthy();
    expect(screen.getAllByLabelText(/password/i).filter((el) => el.tagName === "INPUT")).toHaveLength(1);
    type("Email", "ada@example.com");
    type(/Name/, " Ada ");
    type("Password", "long enough");
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await screen.findByRole("heading", { name: "Check your email" });
    expect(client.signUpWithEmail).toHaveBeenCalledWith("ada@example.com", "long enough", "Ada", {
      sendVerificationLink: true,
    });
    expect(screen.getByText("ada@example.com")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Resend confirmation email" }));
    expect((await screen.findByRole("status")).textContent).toMatch(/another confirmation/);
    expect(client.requestEmailVerification).toHaveBeenCalledWith("ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Back to sign in" }));
    expect(screen.getByRole("heading", { name: "Sign in" })).toBe(document.activeElement);
  });

  it("signs straight in after sign-up when verification is off", async () => {
    const client = fakeClient();
    const onAuthenticated = vi.fn();
    render(
      <AuthCard
        client={client}
        methods={{ ...METHODS, email_verification: false }}
        initialPhase="sign-up"
        onAuthenticated={onAuthenticated}
      />,
    );
    type("Email", "ada@example.com");
    type("Password", "long enough");
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await waitFor(() => expect(onAuthenticated).toHaveBeenCalledWith(AUTH.record));
    expect(screen.queryByText("Check your email")).toBeNull();
  });

  it("confirms a verify token once and continues to sign in with its email", async () => {
    const client = fakeClient();
    const verifyToken = token({ email: "ada@example.com" });
    const card = <AuthCard client={client} methods={METHODS} verifyToken={verifyToken} onAuthenticated={() => {}} />;
    const { rerender } = render(<StrictMode>{card}</StrictMode>);
    await screen.findByRole("heading", { name: "Email confirmed" });
    rerender(<StrictMode>{card}</StrictMode>);
    expect(client.confirmEmailVerification).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Continue to sign in" }));
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("ada@example.com");
  });

  it("explains an expired verify token", async () => {
    const client = fakeClient({ confirmEmailVerification: vi.fn(async () => Promise.reject(new Error("expired"))) });
    render(<AuthCard client={client} methods={METHODS} verifyToken="bad" onAuthenticated={() => {}} />);
    await screen.findByRole("heading", { name: "This link didn’t work" });
    expect(screen.getByRole("button", { name: "Back to sign in" })).toBeTruthy();
  });

  it("sends a reset link in link mode and offers resend and back", async () => {
    const client = fakeClient();
    render(
      <AuthCard client={client} methods={{ ...METHODS, password_reset_mode: "link" }} onAuthenticated={() => {}} />,
    );
    type("Email", "ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Forgot password?" }));
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    await screen.findByRole("heading", { name: "Check your email" });
    expect(client.requestPasswordReset).toHaveBeenCalledWith("ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Resend reset link" }));
    await waitFor(() => expect(client.requestPasswordReset).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: "Back to sign in" })).toBeTruthy();
  });

  it("saves a new password from a reset token and signs in with its email", async () => {
    const client = fakeClient();
    const onAuthenticated = vi.fn();
    const resetToken = token({ email: "ada@example.com" });
    render(<AuthCard client={client} methods={METHODS} resetToken={resetToken} onAuthenticated={onAuthenticated} />);
    type("New password", "brand new pw");
    fireEvent.click(screen.getByRole("button", { name: "Save password" }));
    await waitFor(() => expect(onAuthenticated).toHaveBeenCalledWith(AUTH.record));
    expect(client.confirmPasswordReset).toHaveBeenCalledWith(resetToken, "brand new pw");
    expect(client.signInWithEmail).toHaveBeenCalledWith("ada@example.com", "brand new pw");
  });

  it("returns to sign in after a reset when the token carries no email", async () => {
    const client = fakeClient();
    render(<AuthCard client={client} methods={METHODS} resetToken="opaque" onAuthenticated={() => {}} />);
    type("New password", "brand new pw");
    fireEvent.click(screen.getByRole("button", { name: "Save password" }));
    expect((await screen.findByRole("status")).textContent).toMatch(/Password saved/);
    expect(client.signInWithEmail).not.toHaveBeenCalled();
  });

  it("hides what the server turned off", () => {
    render(
      <AuthCard
        client={fakeClient()}
        methods={{ ...METHODS, providers: { google: true }, signup: false, password_reset: false }}
        initialPhase="sign-up"
        onAuthenticated={() => {}}
      />,
    );
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create account" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Forgot password?" })).toBeNull();
    expect(screen.getByText("Continue with Google")).toBeTruthy();
  });

  it("draws no brand unless one is given", () => {
    const { container, rerender } = render(
      <AuthCard client={fakeClient()} methods={METHODS} onAuthenticated={() => {}} />,
    );
    expect(container.querySelector(".pbauth-card__brand")).toBeNull();
    expect(container.querySelector(".pbauth-card__header")!.children).toHaveLength(1);
    rerender(<AuthCard client={fakeClient()} methods={METHODS} brand="Acme" onAuthenticated={() => {}} />);
    expect(container.querySelector(".pbauth-card__brand")!.textContent).toBe("Acme");
  });

  it("offers the remembered sign-in as a solid hero button above every other option and lets visitors use another account", () => {
    const client = remembering({ email: "ada.lovelace@gmail.com", provider: "google" });
    const { container } = render(
      <AuthCard client={client} methods={METHODS} returnTo="/app" onAuthenticated={() => {}} />,
    );
    const saved = screen.getByRole("button", { name: "Continue with Google as ada.lovelace@gmail.com" });
    expect(saved.classList.contains("pbauth-remembered--hero")).toBe(true);
    expect(saved.textContent).toContain("Continue as ada.lovelace@gmail.com");
    const badge = within(saved).getByText("Last used");
    expect(saved.getAttribute("aria-describedby")).toBe(badge.id);
    expect(within(saved).getByText("ada.lovelace@gmail.com").title).toBe("ada.lovelace@gmail.com");
    expect(screen.queryByText(/Not you\?/)).toBeNull();
    expect(screen.getByRole("button", { name: "Use another account" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue" }).classList.contains("pbauth-button--secondary")).toBe(true);
    expect(screen.getAllByRole("button", { name: /^Continue with \w[\w ]*$/ })).toHaveLength(6);
    expect(screen.getByLabelText("Email")).toBeTruthy();
    expect(container.querySelector(".pbauth-card--banded .pbauth-card__footer")).not.toBeNull();

    fireEvent.click(saved);
    expect(client.signInWithProvider).toHaveBeenCalledWith("google", {
      emailHint: "ada.lovelace@gmail.com",
      returnTo: "/app",
    });
    expect(
      screen.getAllByRole("button", { name: /^Continue with/ }).every((b) => (b as HTMLButtonElement).disabled),
    ).toBe(true);

    cleanup();

    // Google (selectAccount: true) clears remembered login and launches the chooser without emailHint.
    const googleClient = remembering({ email: "ada@gmail.com", provider: "google" });
    render(<AuthCard client={googleClient} methods={METHODS} returnTo="/app" onAuthenticated={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Use another account" }));
    expect(googleClient.saveRememberedLogin).toHaveBeenCalledWith(null);
    expect(googleClient.signInWithProvider).toHaveBeenCalledWith("google", { returnTo: "/app" });

    cleanup();

    // GitHub (selectAccount: false) clears the hero, moves focus to the heading, and promotes email Continue back to primary.
    const githubClient = remembering({ email: "ada@github.com", provider: "github" });
    render(<AuthCard client={githubClient} methods={METHODS} onAuthenticated={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Use another account" }));
    expect(githubClient.saveRememberedLogin).toHaveBeenCalledWith(null);
    expect(githubClient.signInWithProvider).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Sign in" }));
    expect(screen.queryByRole("button", { name: /as ada@github\.com/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Continue" }).classList.contains("pbauth-button--primary")).toBe(true);
  });

  it("collapses to the remembered sign-in and switches to the other options and back", () => {
    const { container } = render(
      <AuthCard
        client={remembering({ email: "ada@gmail.com", provider: "google" })}
        methods={METHODS}
        rememberedStyle="collapsed"
        onAuthenticated={() => {}}
      />,
    );
    const hero = screen.getByRole("button", { name: "Continue with Google as ada@gmail.com" });
    expect(hero.classList.contains("pbauth-remembered--hero")).toBe(true);
    expect(hero.textContent).toContain("Continue as ada@gmail.com");
    expect(hero.getAttribute("aria-describedby")).toBe(within(hero).getByText("Last used").id);
    expect(container.querySelector(".pbauth-card--banded")).toBeNull();
    expect(screen.queryByRole("group", { name: "Sign in with" })).toBeNull();
    expect(screen.queryByLabelText("Email")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sign in with another account" }));
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Sign in" }));
    expect(container.querySelector(".pbauth-card--banded")).not.toBeNull();
    expect(screen.queryByRole("button", { name: /as ada@gmail\.com/ })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Continue with/ })).toHaveLength(6);
    fireEvent.click(screen.getByRole("button", { name: "Use saved account" }));
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Sign in" }));
    expect(screen.getByRole("button", { name: "Continue with Google as ada@gmail.com" })).toBeTruthy();
  });

  it("hides a remembered provider the server turned off, syncs rememberedStyle off, and omits unbanded footer", () => {
    const client = remembering({ email: "ada@gmail.com", provider: "google" });
    const { container, rerender } = render(
      <AuthCard
        client={client}
        methods={{ ...METHODS, providers: { github: true }, signup: false }}
        onAuthenticated={() => {}}
      />,
    );
    expect(screen.queryByRole("button", { name: /as ada@gmail\.com/ })).toBeNull();
    expect(container.querySelector(".pbauth-card--banded")).toBeNull();
    expect(container.querySelector(".pbauth-card__footer")).toBeNull();
    rerender(<AuthCard client={client} methods={METHODS} rememberedStyle="inline" onAuthenticated={() => {}} />);
    expect(screen.getByRole("button", { name: /as ada@gmail\.com/ })).toBeTruthy();
    rerender(<AuthCard client={client} methods={METHODS} rememberedStyle="off" onAuthenticated={() => {}} />);
    expect(screen.queryByRole("button", { name: /as ada@gmail\.com/ })).toBeNull();
  });

  it("opens a remembered email login on step 2 with an editable field and corner last-used badge", () => {
    render(
      <AuthCard
        client={remembering({ email: "ada@example.com", provider: "email" })}
        methods={METHODS}
        onAuthenticated={() => {}}
      />,
    );
    const emailInput = screen.getByLabelText("Email") as HTMLInputElement;
    expect(emailInput.value).toBe("ada@example.com");
    expect(emailInput.readOnly).toBe(false);
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
    expect(screen.getByLabelText("Password")).toBeTruthy();
    const badge = screen.getByText("Last used");
    expect(badge.classList.contains("pbauth-badge--corner")).toBe(true);
    expect(emailInput.getAttribute("aria-describedby")).toBe(badge.id);
    expect(screen.queryByRole("button", { name: /as ada@example\.com/ })).toBeNull();
    expect(
      emailInput.compareDocumentPosition(screen.getByRole("group", { name: "Sign in with" })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    type("Email", "other@example.com");
    expect(screen.queryByText("Last used")).toBeNull();
    expect(emailInput.getAttribute("aria-describedby")).toBeNull();
  });

  it("keeps only the pending status from ticket arrival through navigation", async () => {
    window.history.replaceState(null, "", "/signin#pbauth_ticket=once&pbauth_provider=google");
    const client = fakeClient({ completeRedirect: vi.fn(async () => ({ kind: "login", auth: AUTH }) as const) });
    const onAuthenticated = vi.fn();
    render(
      <StrictMode>
        <AuthCard client={client} onAuthenticated={onAuthenticated} legal={<a href="/privacy">Privacy</a>} />
      </StrictMode>,
    );
    expect(screen.getByRole("status").textContent).toContain(en.messages.signingInStatus);
    expect(screen.queryByRole("heading")).toBeNull();
    await waitFor(() => expect(onAuthenticated).toHaveBeenCalledWith(AUTH.record));
    expect(client.completeRedirect).toHaveBeenCalledOnce();
    expect(client.getMethods).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain(en.messages.signingInStatus);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("shows the message of a redirect that came back with an error", async () => {
    window.history.replaceState(null, "", "/signin#pbauth_ticket=expired");
    const client = fakeClient({
      completeRedirect: vi.fn(
        async () =>
          ({
            kind: "error",
            reason: "expired",
            provider: "apple",
            message: "Apple sign-in took too long and expired. Try again.",
          }) as const,
      ),
    });
    render(<AuthCard client={client} onAuthenticated={() => {}} />);
    expect(await screen.findByRole("button", { name: "Continue with Apple" })).toBeTruthy();
    expect((await screen.findByRole("alert")).textContent).toBe("Apple sign-in took too long and expired. Try again.");
  });

  it("finishes a redirect once per mount, even when the client changes", async () => {
    const first = fakeClient({ completeRedirect: vi.fn(async () => ({ kind: "login", auth: AUTH }) as const) });
    const onAuthenticated = vi.fn();
    const { rerender } = render(<AuthCard client={first} methods={METHODS} onAuthenticated={onAuthenticated} />);
    await waitFor(() => expect(onAuthenticated).toHaveBeenCalledOnce());
    const second = fakeClient();
    rerender(<AuthCard client={second} methods={METHODS} onAuthenticated={onAuthenticated} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onAuthenticated).toHaveBeenCalledOnce();
    expect(second.completeRedirect).not.toHaveBeenCalled();
  });

  it("shows social sign-in alone without the email form or divider", () => {
    render(
      <AuthCard client={fakeClient()} methods={{ ...METHODS, email_password: false }} onAuthenticated={() => {}} />,
    );
    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(screen.queryByRole("separator")).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Continue with/ })).toHaveLength(6);
  });

  it("verifies signup with a 6-digit OTP by default, handles paste and resend cooldown, and authenticates in place", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const client = fakeClient({
      requestEmailVerificationOTP: vi
        .fn()
        .mockResolvedValueOnce({ otpId: "otp-v1" })
        .mockResolvedValueOnce({ otpId: "otp-v2" }),
    });
    const onAuthenticated = vi.fn();
    render(<AuthCard client={client} methods={METHODS} onAuthenticated={onAuthenticated} />);

    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    type("Email", "ada@example.com");
    type("Password", "supersecret");
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    await screen.findByRole("heading", { name: "Enter verification code" });
    expect(client.signUpWithEmail).toHaveBeenCalledWith("ada@example.com", "supersecret", undefined, {
      sendVerificationLink: false,
    });
    expect(client.requestEmailVerificationOTP).toHaveBeenCalledWith("ada@example.com");

    // Resend button starts in 30s cooldown, counts down, and enables resend
    const waitBtn = screen.getByRole("button", { name: /Resend code \(30s\)/ });
    expect((waitBtn as HTMLButtonElement).disabled).toBe(true);

    await vi.advanceTimersByTimeAsync(30_000);

    const resendBtn = screen.getByRole("button", { name: "Resend code" });
    expect((resendBtn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(resendBtn);
    await screen.findByText("We sent a new verification code.");
    expect(client.requestEmailVerificationOTP).toHaveBeenCalledTimes(2);
    vi.useRealTimers();

    // Segmented 6-slot OTP renders 6 cells + separator, and paste formatted code populates slots
    const slots = document.querySelectorAll(".pbauth-otp__slot");
    expect(slots).toHaveLength(6);
    expect(document.querySelectorAll(".pbauth-otp__sep")).toHaveLength(1);
    const otpInput = screen.getByLabelText("Verification code") as HTMLInputElement;
    fireEvent.paste(otpInput, { clipboardData: { getData: () => "123-456" } });
    expect(otpInput.value).toBe("123456");
    expect([...slots].map((s) => s.textContent).join("")).toBe("123456");

    fireEvent.click(screen.getByRole("button", { name: "Verify and continue" }));
    await waitFor(() => expect(onAuthenticated).toHaveBeenCalledWith(AUTH.record));
    expect(client.confirmEmailVerificationOTP).toHaveBeenCalledWith("otp-v2", "123456", "supersecret");
  });

  it("recovers an unverified 403 password sign-in into OTP verification when verification_mode is otp", async () => {
    const client = fakeClient({
      signInWithEmail: vi.fn(async () => {
        throw new ClientResponseError({
          status: 403,
          response: { message: "The request doesn't satisfy the collection requirements to authenticate." },
        });
      }),
    });
    const onAuthenticated = vi.fn();
    render(<AuthCard client={client} methods={METHODS} onAuthenticated={onAuthenticated} />);

    type("Email", "unverified@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    type("Password", "supersecret");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await screen.findByRole("heading", { name: "Enter verification code" });
    expect(client.requestEmailVerificationOTP).toHaveBeenCalledWith("unverified@example.com");
    type("Verification code", "654321");
    fireEvent.click(screen.getByRole("button", { name: "Verify and continue" }));
    await waitFor(() => expect(onAuthenticated).toHaveBeenCalledWith(AUTH.record));
    expect(client.confirmEmailVerificationOTP).toHaveBeenCalledWith("otp-verify-1", "654321", "supersecret");
  });

  it("resets password with a 6-digit OTP by default and authenticates in place", async () => {
    const client = fakeClient();
    const onAuthenticated = vi.fn();
    render(
      <AuthCard client={client} methods={{ ...METHODS, min_password_length: 10 }} onAuthenticated={onAuthenticated} />,
    );

    type("Email", "ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Forgot password?" }));
    fireEvent.click(screen.getByRole("button", { name: "Send reset code" }));

    await screen.findByRole("heading", { name: "Reset your password" });
    expect(client.requestPasswordResetOTP).toHaveBeenCalledWith("ada@example.com");
    expect(screen.getByText("At least 10 characters.")).toBeTruthy();

    type("Verification code", "246810");
    type("New password", "newpassword123");
    fireEvent.click(screen.getByRole("button", { name: "Save password" }));
    await waitFor(() => expect(onAuthenticated).toHaveBeenCalledWith(AUTH.record));
    expect(client.confirmPasswordResetOTP).toHaveBeenCalledWith("otp-reset-1", "246810", "newpassword123");
  });

  it("supports optional passwordless OTP sign-in alongside password auth and standalone", async () => {
    const client = fakeClient();
    const onAuthenticated = vi.fn();
    const { unmount } = render(
      <AuthCard client={client} methods={{ ...METHODS, otp_login: true }} onAuthenticated={onAuthenticated} />,
    );

    type("Email", "otp@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in with a one-time code" }));
    await screen.findByRole("heading", { name: "Sign in with a code" });
    fireEvent.click(screen.getByRole("button", { name: "Send sign-in code" }));
    await screen.findByRole("heading", { name: "Enter sign-in code" });
    type("Verification code", "998877");
    fireEvent.click(screen.getByRole("button", { name: "Sign in with code" }));
    await waitFor(() => expect(onAuthenticated).toHaveBeenCalledWith(AUTH.record));
    expect(client.requestOTP).toHaveBeenCalledWith("otp@example.com");
    expect(client.signInWithOTP).toHaveBeenCalledWith("otp-login-1", "998877");
    unmount();

    // Standalone OTP-only mode when email_password is false and otp_login is true
    render(
      <AuthCard
        client={fakeClient()}
        methods={{ ...METHODS, providers: {}, email_password: false, otp_login: true }}
        onAuthenticated={() => {}}
      />,
    );
    expect(screen.getByRole("heading", { name: "Sign in with a code" })).toBeTruthy();
  });

  it("localizes AuthCard, SocialSignIn, LinkedAccounts, and maps PocketBase error codes across built-in and custom locales", async () => {
    registerLocale(tr);
    registerLocale(ar);
    registerLocale({ code: "pt-BR", messages: { signInTitle: "Entrar" } });

    expect(resolveLocale("tr-TR").code).toBe("tr");
    expect(resolveLocale("xx-UNKNOWN").code).toBe("en");
    expect(resolveLocale("pt-BR").messages.signInTitle).toBe("Entrar");
    expect(resolveLocale("pt-BR").messages.createAccountButton).toBe(en.messages.createAccountButton);
    expect(formatMessage("Hello {name}", { name: "Ada" })).toBe("Hello Ada");
    expect(es.code).toBe("es");
    expect(fr.code).toBe("fr");
    expect(de.code).toBe("de");

    // 1. Arabic RTL via PBAuthProvider + localized 429 & duplicate email errors
    const dupClient = fakeClient({
      signUpWithEmail: vi.fn(async () => {
        throw new ClientResponseError({
          status: 400,
          response: { data: { email: { code: "validation_not_unique", message: "Value must be unique." } } },
        });
      }),
      signInWithEmail: vi.fn(async () => {
        throw new ClientResponseError({ status: 429, response: { message: "Too Many Requests." } });
      }),
      listConnectedAccounts: vi.fn(async () => ({
        accounts: [{ id: "g1", provider: "google", email: "ada@gmail.com" }],
        providers: { google: true, github: true },
      })),
    });

    const { container, rerender } = render(
      <PBAuthProvider locale="ar">
        <AuthCard client={dupClient} methods={METHODS} onAuthenticated={() => {}} />
        <LinkedAccounts client={dupClient} />
      </PBAuthProvider>,
    );

    const card = container.querySelector(".pbauth-card")!;
    expect(card.getAttribute("dir")).toBe("rtl");
    expect(screen.getByRole("heading", { name: "تسجيل الدخول" })).toBeTruthy();
    expect(
      (await screen.findByRole("heading", { name: "حسابات تسجيل الدخول" })).closest("section")?.getAttribute("dir"),
    ).toBe("rtl");

    // Trigger 429 rate-limit localized error
    type("البريد الإلكتروني", "ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: ar.messages.continueButton }));
    type("كلمة المرور", "supersecret");
    fireEvent.click(screen.getByRole("button", { name: "تسجيل الدخول" }));
    expect((await screen.findByRole("alert")).textContent).toBe(ar.messages.rateLimitedError);

    // Unknown error message falls back cleanly to server message
    (dupClient.signInWithEmail as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new ClientResponseError({ status: 400, response: { message: "Custom server maintenance note." } }),
    );
    fireEvent.click(screen.getByRole("button", { name: "تسجيل الدخول" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Custom server maintenance note.");

    // Redirect error in LinkedAccounts is also localized under Arabic
    (dupClient.completeRedirect as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      kind: "error",
      reason: "cancelled",
      provider: "github",
      message: "GitHub sign-in was cancelled. Nothing changed.",
    });
    rerender(
      <PBAuthProvider locale={ar}>
        <LinkedAccounts client={dupClient} />
      </PBAuthProvider>,
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      formatMessage(ar.messages.redirectCancelled, { provider: "GitHub" }),
    );

    // Switch to Turkish + partial message override via prop
    rerender(
      <PBAuthProvider locale="tr">
        <AuthCard
          client={dupClient}
          methods={METHODS}
          messages={{ signInTitle: "Özel Giriş" }}
          onAuthenticated={() => {}}
        />
      </PBAuthProvider>,
    );
    expect(screen.getByRole("heading", { name: "Özel Giriş" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hesap oluştur" }));
    type("E-posta", "ada@example.com");
    type("Şifre", "supersecret");
    fireEvent.click(screen.getByRole("button", { name: "Hesap oluştur" }));
    expect((await screen.findByRole("alert")).textContent).toBe(tr.messages.emailAlreadyExists);
  });

  it("supports OTP selection tracking, slot overwrite, formatted change, resend clear, error scoping, 8-digit length, and RTL dir", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const client = fakeClient({
      requestOTP: vi.fn().mockResolvedValueOnce({ otpId: "otp-a" }).mockResolvedValueOnce({ otpId: "otp-b" }),
      signInWithOTP: vi
        .fn()
        .mockRejectedValueOnce(
          new ClientResponseError({ status: 400, response: { message: "Invalid or expired code." } }),
        ),
      confirmPasswordResetOTP: vi.fn().mockRejectedValueOnce(
        new ClientResponseError({
          status: 400,
          response: { data: { password: { code: "validation_max_text_constraint", message: "Too long" } } },
        }),
      ),
    });
    const { container, unmount } = render(
      <AuthCard client={client} methods={{ ...METHODS, otp_login: true }} onAuthenticated={() => {}} />,
    );

    expect(screen.queryByRole("button", { name: "Sign in with a one-time code" })).toBeNull();
    type("Email", "otp@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in with a one-time code" }));
    fireEvent.click(screen.getByRole("button", { name: "Send sign-in code" }));
    await screen.findByRole("heading", { name: "Enter sign-in code" });

    const otpInput = screen.getByLabelText("Verification code") as HTMLInputElement;
    expect(otpInput.getAttribute("aria-describedby")).toBe(`${otpInput.id}-help`);
    expect(document.getElementById(`${otpInput.id}-help`)?.textContent).toBe("Enter the 6-digit code from your email.");

    // Selection tracks to the focused middle slot
    fireEvent.focus(otpInput);
    fireEvent.change(otpInput, { target: { value: "123456", selectionStart: 6 } });
    otpInput.setSelectionRange(2, 2);
    fireEvent.select(otpInput);
    expect(container.querySelectorAll(".pbauth-otp__slot")[2]?.getAttribute("data-active")).toBe("true");

    // Single-digit overwrite replaces the middle slot rather than hitting a maxLength wall
    fireEvent.change(otpInput, { target: { value: "1293456", selectionStart: 3 } });
    expect(otpInput.value).toBe("129456");

    // Non-paste formatted value does not lose the 6th digit
    fireEvent.change(otpInput, { target: { value: "654-321", selectionStart: 7 } });
    expect(otpInput.value).toBe("654321");

    // Failed submit flags OTP invalid and links alert via aria-describedby, then resend clears stale digits
    fireEvent.click(screen.getByRole("button", { name: "Sign in with code" }));
    const alert = await screen.findByRole("alert");
    expect(otpInput.getAttribute("aria-invalid")).toBe("true");
    expect(otpInput.getAttribute("aria-describedby")).toContain(alert.id);
    expect(container.querySelector(".pbauth-otp")?.getAttribute("data-invalid")).toBe("true");

    await vi.advanceTimersByTimeAsync(30_000);
    fireEvent.click(screen.getByRole("button", { name: "Resend code" }));
    await screen.findByText("We sent a new verification code.");
    expect(otpInput.value).toBe("");
    vi.useRealTimers();
    unmount();

    // Reset password error targets PasswordField rather than turning OTP slots red
    const { container: resetContainer, unmount: unmountReset } = render(
      <AuthCard client={client} methods={METHODS} initialPhase="forgot" onAuthenticated={() => {}} />,
    );
    type("Email", "ada@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send reset code" }));
    await screen.findByRole("heading", { name: "Reset your password" });
    type("Verification code", "123456");
    type("New password", "pw");
    fireEvent.click(screen.getByRole("button", { name: "Save password" }));
    await screen.findByRole("alert");
    expect(screen.getByLabelText("Verification code").getAttribute("aria-invalid")).toBeNull();
    expect(resetContainer.querySelector(".pbauth-otp")?.getAttribute("data-invalid")).toBeNull();
    expect(screen.getByLabelText("New password").getAttribute("aria-invalid")).toBe("true");
    unmountReset();

    // 8-digit OTP inside Arabic RTL isolates slots as LTR without the 3+3 separator
    const rtlClient = fakeClient({ requestOTP: vi.fn(async () => ({ otpId: "otp-ar" })) });
    const { container: rtlContainer } = render(
      <PBAuthProvider locale={ar}>
        <AuthCard
          client={rtlClient}
          methods={{ ...METHODS, email_password: false, otp_login: true, otp_length: 8 }}
          onAuthenticated={() => {}}
        />
      </PBAuthProvider>,
    );
    type(ar.messages.email, "rtl@example.com");
    fireEvent.click(screen.getByRole("button", { name: ar.messages.sendSignInCodeButton }));
    await screen.findByRole("heading", { name: ar.messages.otpLoginVerifyTitle });
    expect(rtlContainer.querySelector(".pbauth-card")?.getAttribute("dir")).toBe("rtl");
    expect(rtlContainer.querySelector(".pbauth-otp")?.getAttribute("dir")).toBe("ltr");
    expect(rtlContainer.querySelectorAll(".pbauth-otp__slot")).toHaveLength(8);
    expect(rtlContainer.querySelectorAll(".pbauth-otp__sep")).toHaveLength(0);
  });

  it("omits the optional name field when nameField is false and requires signupTerms with reset on phase switch", async () => {
    const client = fakeClient();
    const { container } = render(
      <AuthCard
        client={client}
        methods={{ ...METHODS, email_verification: false }}
        initialPhase="sign-up"
        nameField={false}
        signupTerms={
          <>
            I agree to the <a href="/terms">Terms</a>
          </>
        }
        onAuthenticated={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText(/Name/)).toBeNull();
    const checkbox = screen.getByRole("checkbox") as HTMLInputElement;
    expect(checkbox.required).toBe(true);
    expect(checkbox.checked).toBe(false);
    expect(container.querySelector(".pbauth-terms__text a")?.getAttribute("href")).toBe("/terms");

    type("Email", "ada@example.com");
    type("Password", "long enough");
    // Unchecked required checkbox blocks submission.
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(client.signUpWithEmail).not.toHaveBeenCalled();

    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(true);

    // Switching phases resets acceptance.
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);

    type("Email", "ada@example.com");
    type("Password", "long enough");
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await waitFor(() =>
      expect(client.signUpWithEmail).toHaveBeenCalledWith("ada@example.com", "long enough", undefined, {
        sendVerificationLink: false,
      }),
    );
  });

  it("supports combined emailFlow without auto-focusing password and preserves step 2 across phase switches", async () => {
    const client = fakeClient();
    const onAuthenticated = vi.fn();
    render(<AuthCard client={client} methods={METHODS} emailFlow="combined" onAuthenticated={onAuthenticated} />);
    const pwInput = screen.getByLabelText("Password") as HTMLInputElement;
    expect(pwInput).not.toBe(document.activeElement);
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(screen.getByLabelText("Password")).toBeTruthy();

    type("Email", "ada@example.com");
    type("Password", "correct horse");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(onAuthenticated).toHaveBeenCalledWith(AUTH.record));
    expect(client.signInWithEmail).toHaveBeenCalledWith("ada@example.com", "correct horse");
  });

  it("launches the account chooser directly for a single selectAccount provider in collapsed mode", () => {
    const googleOnly = remembering({ email: "ada@gmail.com", provider: "google" });
    const { unmount } = render(
      <AuthCard
        client={googleOnly}
        methods={{ ...METHODS, providers: { google: true }, email_password: false, otp_login: false }}
        rememberedStyle="collapsed"
        returnTo="/app"
        onAuthenticated={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign in with another account" }));
    expect(googleOnly.saveRememberedLogin).toHaveBeenCalledWith(null);
    expect(googleOnly.signInWithProvider).toHaveBeenCalledWith("google", { returnTo: "/app" });
    expect(screen.queryByRole("button", { name: "Use saved account" })).toBeNull();
    unmount();

    // Non-selectAccount single provider still opens the chooser view with Use saved account.
    const githubOnly = remembering({ email: "ada@github.com", provider: "github" });
    render(
      <AuthCard
        client={githubOnly}
        methods={{ ...METHODS, providers: { github: true }, email_password: false, otp_login: false }}
        rememberedStyle="collapsed"
        onAuthenticated={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign in with another account" }));
    expect(githubOnly.signInWithProvider).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Use saved account" })).toBeTruthy();
  });
});

describe("AuthPage", () => {
  it("renders split page with feature panel and page-level legal, and omits split class without aside", () => {
    const { container, rerender } = render(
      <AuthPage
        theme="light"
        legal={<p>Terms and Privacy</p>}
        aside={
          <AuthFeaturePanel
            title="Every note,"
            accentTitle="always in sync."
            badge="Free for personal use"
            features={[{ text: "Sync everywhere" }]}
            trust="Encrypted at rest"
          />
        }
      >
        <AuthCard client={fakeClient()} methods={METHODS} onAuthenticated={() => {}} />
      </AuthPage>,
    );

    const page = container.querySelector(".pbauth-page")!;
    expect(page.getAttribute("data-pbauth-theme")).toBe("light");
    expect(page.classList.contains("pbauth-page--split")).toBe(true);
    expect(container.querySelector(".pbauth-card")?.getAttribute("data-pbauth-theme")).toBeNull();
    expect(container.querySelector(".pbauth-panel__accent")?.textContent).toBe("always in sync.");
    expect(screen.getByRole("complementary").textContent).toContain("always in sync.");
    expect(screen.getByText("Free for personal use")).toBeTruthy();
    expect(screen.getByText("Sync everywhere")).toBeTruthy();
    expect(screen.getByText("Encrypted at rest")).toBeTruthy();
    expect(screen.getByText("Terms and Privacy")).toBeTruthy();

    rerender(
      <AuthPage theme="dark" locale={ar} className="custom-split">
        <AuthFeaturePanel
          title="Every note,"
          badge="Beta"
          badgeIcon={false}
          features={[{ icon: <span data-testid="custom-feat-icon" />, text: "Fast" }]}
          trust="Private"
          trustIcon={<span data-testid="custom-trust-icon" />}
        >
          <p>Custom footer child</p>
        </AuthFeaturePanel>
        <AuthCard client={fakeClient()} methods={METHODS} theme="light" onAuthenticated={() => {}} />
      </AuthPage>,
    );
    const darkPage = container.querySelector(".pbauth-page")!;
    expect(darkPage.getAttribute("data-pbauth-theme")).toBe("dark");
    expect(darkPage.getAttribute("dir")).toBe("rtl");
    expect(darkPage.classList.contains("custom-split")).toBe(true);
    expect(darkPage.classList.contains("pbauth-page--split")).toBe(false);
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(container.querySelector(".pbauth-card")?.getAttribute("data-pbauth-theme")).toBe("light");
    expect(container.querySelector(".pbauth-card")?.getAttribute("dir")).toBe("rtl");
    expect(screen.getByRole("heading", { name: ar.messages.signInTitle })).toBeTruthy();
    expect(container.querySelector(".pbauth-panel__pill svg")).toBeNull();
    expect(screen.getByTestId("custom-feat-icon")).toBeTruthy();
    expect(screen.getByTestId("custom-trust-icon")).toBeTruthy();
    expect(screen.getByText("Custom footer child")).toBeTruthy();
  });
});

describe("LinkedAccounts", () => {
  const LIST: AccountsList = {
    accounts: [
      { id: "g1", provider: "google", email: "ada@gmail.com" },
      { id: "h1", provider: "github", email: "ada@github.com" },
      { id: "g2", provider: "google", email: "ada@work.com" },
    ],
    providers: { google: true, microsoft: true, github: true, oidc2: true },
    max_per_provider: { google: 3, github: 1 },
  };
  const listing = (list: AccountsList) => vi.fn(async () => structuredClone(list));

  it("groups several Google accounts and offers connect per provider within limits", async () => {
    render(<LinkedAccounts client={fakeClient({ listConnectedAccounts: listing(LIST) })} />);
    const connected = await screen.findByRole("region", { name: "Connected" });
    expect(
      within(connected)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual([
      expect.stringContaining("ada@gmail.com"),
      expect.stringContaining("ada@work.com"),
      expect.stringContaining("ada@github.com"),
    ]);
    const add = screen.getByRole("region", { name: "Add a sign-in" });
    expect(within(add).getByRole("button", { name: "Connect another Google account" })).toBeTruthy();
    expect(within(add).getByRole("button", { name: "Connect Microsoft account" })).toBeTruthy();
    expect(within(add).getByRole("button", { name: "Connect ChatGPT account" })).toBeTruthy();
    expect(within(add).queryByRole("button", { name: /GitHub/ })).toBeNull();
    expect(within(add).getByText("Limit reached")).toBeTruthy();
  });

  it("connects another Google account and reloads", async () => {
    const client = fakeClient({ listConnectedAccounts: listing(LIST) });
    render(<LinkedAccounts client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: "Connect another Google account" }));
    expect(client.proveSocialAccount).toHaveBeenCalledWith("google");
    await waitFor(() => expect(client.connectSocialAccount).toHaveBeenCalledWith("p"));
    await waitFor(() => expect(client.listConnectedAccounts).toHaveBeenCalledTimes(2));
    expect((await screen.findByRole("status")).textContent).toMatch(/Connected Google/);
  });

  it("asks before unlinking and keeps the account on Keep", async () => {
    const client = fakeClient({ listConnectedAccounts: listing(LIST) });
    render(<LinkedAccounts client={client} />);
    const ask = await screen.findByRole("button", { name: "Unlink Google ada@work.com…" });
    fireEvent.click(ask);
    expect(screen.getByRole("button", { name: "Keep" })).toBe(document.activeElement);
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Unlink Google ada@work.com…" })).toBe(document.activeElement),
    );
    expect(client.disconnectSocialAccount).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Unlink Google ada@work.com…" }));
    fireEvent.click(screen.getByRole("button", { name: "Unlink Google ada@work.com" }));
    await waitFor(() => expect(client.disconnectSocialAccount).toHaveBeenCalledWith("g2"));
  });

  it("blocks a provider whose limit is 0 and keeps a missing limit unlimited", async () => {
    const list: AccountsList = { ...LIST, max_per_provider: { microsoft: 0 } };
    render(<LinkedAccounts client={fakeClient({ listConnectedAccounts: listing(list) })} />);
    const add = await screen.findByRole("region", { name: "Add a sign-in" });
    const row = add.querySelector("[data-provider='microsoft']")!;
    expect(within(row as HTMLElement).queryByRole("button")).toBeNull();
    expect(within(row as HTMLElement).getByText("Not available")).toBeTruthy();
    expect(within(add).getByRole("button", { name: "Connect another GitHub account" })).toBeTruthy();
  });

  it("finishes a connect redirect, reloads and says what connected", async () => {
    const proof = { proof: "p", owner: "", provider: "huggingface" as const, email: "ada@hf.co" };
    const client = fakeClient({
      listConnectedAccounts: listing(LIST),
      completeRedirect: vi.fn(async () => ({ kind: "connect", proof, conflict: false }) as const),
    });
    render(
      <StrictMode>
        <LinkedAccounts client={client} />
      </StrictMode>,
    );
    expect((await screen.findByText("Connected Hugging Face (ada@hf.co).")).getAttribute("role")).toBe("status");
    expect(client.completeRedirect).toHaveBeenCalledOnce();
    expect(client.listConnectedAccounts).toHaveBeenCalledTimes(3);
  });

  it("hands a conflicting connect redirect to onMergeConflict and resumes the merge through a redirect", async () => {
    const proof = { proof: "theirs", owner: "other", provider: "microsoft" as const, email: "ada@outlook.com" };
    const client = fakeClient({
      listConnectedAccounts: listing(LIST),
      completeRedirect: vi.fn(async () => ({ kind: "connect", proof, conflict: true }) as const),
      proveSocialAccount: vi.fn(async (provider: ProviderId) => ({ proof: "mine", owner: "me", provider, email: "" })),
    });
    const onMergeConflict = vi.fn();
    render(<LinkedAccounts client={client} onMergeConflict={onMergeConflict} />);
    await waitFor(() => expect(onMergeConflict).toHaveBeenCalledOnce());
    const conflict = onMergeConflict.mock.calls[0][0];
    expect(conflict.proof).toBe(proof);
    expect(conflict.accounts).toHaveLength(3);
    await conflict.confirmWith("google", "ada@gmail.com");
    expect(client.proveSocialAccount).toHaveBeenCalledWith("google", {
      emailHint: "ada@gmail.com",
      mergeProof: "theirs",
    });
    expect(client.connectSocialAccount).toHaveBeenCalledWith("theirs", { currentProof: "mine", merge: true });
  });

  it("never offers to unlink the only sign-in", async () => {
    const only: AccountsList = { accounts: [LIST.accounts[0]], providers: LIST.providers };
    render(<LinkedAccounts client={fakeClient({ listConnectedAccounts: listing(only) })} />);
    const connected = await screen.findByRole("region", { name: "Connected" });
    expect(within(connected).queryByRole("button")).toBeNull();
    expect(within(connected).getByText("Connected", { selector: ".pbauth-badge" }).title).toMatch(/only sign-in/);
  });

  it("refuses a sign-in owned by another account unless the app handles merging", async () => {
    const prove = vi.fn(async (provider: ProviderId) => ({ proof: "p", owner: "other", provider, email: "x@y.z" }));
    const client = fakeClient({ listConnectedAccounts: listing(LIST), proveSocialAccount: prove });
    const { unmount } = render(<LinkedAccounts client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: "Connect Microsoft account" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/belongs to another account/);
    expect(client.connectSocialAccount).not.toHaveBeenCalled();
    unmount();

    const onMergeConflict = vi.fn();
    render(<LinkedAccounts client={client} onMergeConflict={onMergeConflict} />);
    fireEvent.click(await screen.findByRole("button", { name: "Connect Microsoft account" }));
    await waitFor(() => expect(onMergeConflict).toHaveBeenCalled());
    prove.mockImplementationOnce(async (provider) => ({ proof: "mine", owner: "me", provider, email: "" }));
    await onMergeConflict.mock.calls[0][0].confirmWith("google", "ada@gmail.com");
    expect(client.connectSocialAccount).toHaveBeenCalledWith("p", { currentProof: "mine", merge: true });
  });

  it("supports embedded appearance, sr-only title, omitted description, and clears matching remembered login on unlink", async () => {
    const saveRememberedLogin = vi.fn();
    const client = fakeClient({
      listConnectedAccounts: listing(LIST),
      readRememberedLogin: () => ({ email: "ada@work.com", provider: "google" }),
      saveRememberedLogin,
    });
    const { container, rerender } = render(
      <LinkedAccounts client={client} appearance="embedded" title={false} description={false} />,
    );
    const region = await screen.findByRole("region", { name: "Sign-in accounts" });
    expect(region.classList.contains("pbauth-embedded")).toBe(true);
    expect(region.classList.contains("pbauth-card")).toBe(false);
    expect(screen.getByRole("heading", { name: "Sign-in accounts" }).classList.contains("pbauth-sr-only")).toBe(true);
    expect(container.querySelector(".pbauth-card__subtitle")).toBeNull();

    // Unlinking a non-matching account keeps remembered login.
    fireEvent.click(screen.getByRole("button", { name: "Unlink GitHub ada@github.com…" }));
    fireEvent.click(screen.getByRole("button", { name: "Unlink GitHub ada@github.com" }));
    await screen.findByText(/Unlinked GitHub/);
    expect(saveRememberedLogin).not.toHaveBeenCalled();

    // Unlinking the matching account clears remembered login.
    fireEvent.click(screen.getByRole("button", { name: "Unlink Google ada@work.com…" }));
    fireEvent.click(screen.getByRole("button", { name: "Unlink Google ada@work.com" }));
    await waitFor(() => expect(saveRememberedLogin).toHaveBeenCalledWith(null));

    // Omitting description with title={false} also omits default subtitle, while explicit description renders.
    rerender(<LinkedAccounts client={client} title={false} />);
    expect(container.querySelector(".pbauth-card__subtitle")).toBeNull();
    rerender(<LinkedAccounts client={client} title={false} description="Manage logins" />);
    expect(container.querySelector(".pbauth-card__subtitle")?.textContent).toBe("Manage logins");
  });

  it("renders an inline merge confirmation panel when allowMerge is true and merges on confirmation", async () => {
    const prove = vi
      .fn()
      .mockResolvedValueOnce({ proof: "theirs", owner: "other", provider: "microsoft", email: "ada@outlook.com" })
      .mockResolvedValueOnce({ proof: "theirs", owner: "other", provider: "microsoft", email: "ada@outlook.com" })
      .mockResolvedValueOnce({ proof: "wrong", owner: "other", provider: "google", email: "wrong@gmail.com" })
      .mockResolvedValueOnce({ proof: "mine", owner: "me", provider: "google", email: "ada@gmail.com" });
    const client = fakeClient({ listConnectedAccounts: listing(LIST), proveSocialAccount: prove });
    render(<LinkedAccounts client={client} allowMerge />);

    fireEvent.click(await screen.findByRole("button", { name: "Connect Microsoft account" }));
    const box = await screen.findByRole("region", { name: "Combine accounts?" });
    expect(box.classList.contains("pbauth-merge-box")).toBe(true);
    expect(within(box).getByText(/Microsoft \(ada@outlook.com\)/)).toBeTruthy();
    expect(within(box).getByRole("button", { name: "Confirm with Google (ada@gmail.com)" })).toBeTruthy();
    expect(within(box).getByRole("button", { name: "Confirm with Google (ada@work.com)" })).toBeTruthy();
    expect(within(box).getByRole("button", { name: "Confirm with GitHub (ada@github.com)" })).toBeTruthy();

    // Cancel closes the panel without connecting.
    fireEvent.click(within(box).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("region", { name: "Combine accounts?" })).toBeNull();
    expect(client.connectSocialAccount).not.toHaveBeenCalled();

    // Re-open conflict, test wrong account error keeping panel open, then confirm with matching account.
    fireEvent.click(screen.getByRole("button", { name: "Connect Microsoft account" }));
    const box2 = await screen.findByRole("region", { name: "Combine accounts?" });
    fireEvent.click(within(box2).getByRole("button", { name: "Confirm with Google (ada@gmail.com)" }));
    expect((await screen.findByRole("alert")).textContent).toBe(en.messages.conflictWrongAccount);
    expect(screen.getByRole("region", { name: "Combine accounts?" })).toBeTruthy();

    fireEvent.click(within(box2).getByRole("button", { name: "Confirm with Google (ada@gmail.com)" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Combine accounts?" })).toBeNull());
    expect(client.connectSocialAccount).toHaveBeenCalledWith("theirs", { currentProof: "mine", merge: true });
    expect((await screen.findByRole("status")).textContent).toBe(en.messages.mergedSuccess);
  });

  it("opens inline merge confirmation when a redirect returns a conflict and allowMerge is true", async () => {
    const proof = { proof: "theirs", owner: "other", provider: "microsoft" as const, email: "ada@outlook.com" };
    const client = fakeClient({
      listConnectedAccounts: listing(LIST),
      completeRedirect: vi.fn(async () => ({ kind: "connect", proof, conflict: true }) as const),
    });
    render(<LinkedAccounts client={client} allowMerge />);
    const box = await screen.findByRole("region", { name: "Combine accounts?" });
    expect(within(box).getByRole("button", { name: "Confirm with Google (ada@gmail.com)" })).toBeTruthy();
  });
});

type OAuthConfig = {
  urlCallback: (url: string) => void;
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  requestKey: string;
  headers?: Record<string, string>;
};

describe("createPBAuthClient", () => {
  function fakePb() {
    const users = {
      authWithOAuth2: vi.fn(async (config: OAuthConfig): Promise<RecordAuthResponse> => {
        config.urlCallback("https://provider.example/auth?client_id=x");
        if (config.headers?.[DEFAULT_PROOF_HEADER]) {
          return { ...AUTH, meta: { proof: "proof", owner: "", provider: "oidc2", email: "a@b.c" } };
        }
        return { ...AUTH, meta: { email: AUTH.record.email } };
      }),
      listAuthMethods: vi.fn(),
      authWithPassword: vi.fn(async () => AUTH),
      create: vi.fn(async () => AUTH.record),
      requestVerification: vi.fn(async () => true),
      confirmPasswordReset: vi.fn(async () => true),
    };
    const pb = {
      collection: vi.fn(() => users),
      send: vi.fn(),
      cancelRequest: vi.fn(),
      authStore: { record: { id: "me" }, save: vi.fn() },
    };
    return { pb, users, client: createPBAuthClient(pb as unknown as PocketBase, { flow: "popup" }) };
  }
  function stubPopup() {
    const popup = { closed: false, close: vi.fn(), location: { href: "" } };
    const open = vi.fn(() => popup);
    vi.stubGlobal("open", open);
    return { popup, open };
  }

  it("maps UI keys to PocketBase names and sets scopes and account selection", async () => {
    const { users, client } = fakePb();
    const { popup, open } = stubPopup();
    await client.signInWithProvider("google", "ada@example.com");
    expect(open).toHaveBeenCalledWith("about:blank", "_blank", "popup,width=520,height=720");
    expect(users.authWithOAuth2).toHaveBeenLastCalledWith(
      expect.objectContaining({ provider: "google", scopes: ["openid", "email", "profile"] }),
    );
    const url = new URL(popup.location.href);
    expect(url.searchParams.get("prompt")).toBe("select_account");
    expect(url.searchParams.get("login_hint")).toBe("ada@example.com");
    expect(popup.close).toHaveBeenCalled();

    await client.signInWithProvider("huggingface");
    expect(users.authWithOAuth2).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "oidc" }));
    expect(new URL(popup.location.href).searchParams.has("prompt")).toBe(false);
    await client.signInWithProvider("microsoft");
    expect(users.authWithOAuth2).toHaveBeenLastCalledWith(
      expect.objectContaining({ provider: "microsoft", scopes: ["openid", "email", "profile", "User.Read"] }),
    );
    expect(new URL(popup.location.href).searchParams.get("prompt")).toBe("select_account");
  });

  it("explains a blocked popup and a cancelled sign-in", async () => {
    const { users, client } = fakePb();
    vi.stubGlobal(
      "open",
      vi.fn(() => null),
    );
    await expect(client.signInWithProvider("github")).rejects.toThrow(/Allow the sign-in popup/);
    stubPopup();
    users.authWithOAuth2.mockRejectedValueOnce(new ClientResponseError({ isAbort: true }));
    await expect(client.signInWithProvider("github")).rejects.toThrow(/cancelled/);
  });

  it("cancels when the popup closes before the code exchange, and never after it", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}")),
    );
    const { pb, users, client } = fakePb();
    const { popup } = stubPopup();
    let finish: (value: RecordAuthResponse) => void = () => {};
    let key = "";
    users.authWithOAuth2.mockImplementationOnce(
      (config) => new Promise((resolve) => ((key = config.requestKey), (finish = resolve))),
    );
    const first = client.signInWithProvider("github");
    popup.closed = true;
    vi.advanceTimersByTime(300);
    expect(pb.cancelRequest).toHaveBeenCalledWith(key);
    finish(AUTH);
    await first;

    pb.cancelRequest.mockClear();
    popup.closed = false;
    users.authWithOAuth2.mockImplementationOnce((config) => {
      void config.fetch("/api/collections/users/auth-with-oauth2");
      return new Promise((resolve) => (finish = resolve));
    });
    const second = client.signInWithProvider("github");
    popup.closed = true;
    vi.advanceTimersByTime(1000);
    expect(pb.cancelRequest).not.toHaveBeenCalled();
    finish(AUTH);
    await expect(second).resolves.toBe(AUTH);
  });

  it("proves an account with the proof header and reads the meta", async () => {
    const { users, client } = fakePb();
    stubPopup();
    expect(await client.proveSocialAccount("chatgpt")).toEqual({
      proof: "proof",
      owner: "",
      provider: "chatgpt",
      email: "a@b.c",
    });
    expect(users.authWithOAuth2).toHaveBeenLastCalledWith(
      expect.objectContaining({ provider: "oidc2", headers: { [DEFAULT_PROOF_HEADER]: "1" } }),
    );
    users.authWithOAuth2.mockResolvedValueOnce({
      ...AUTH,
      meta: { proof: "", owner: "", provider: "github", email: "" },
    });
    await expect(client.proveSocialAccount("github")).rejects.toThrow(/did not confirm/);
  });

  it("normalises provider keys from the methods route and falls back to PocketBase", async () => {
    const { pb, users, client } = fakePb();
    pb.send.mockResolvedValueOnce({ ...METHODS, providers: { huggingface: true, chatgpt: false, google: true } });
    expect((await client.getMethods()).providers).toEqual({ oidc: true, oidc2: false, google: true });
    expect(pb.send).toHaveBeenLastCalledWith("/api/auth/methods", expect.objectContaining({ requestKey: null }));

    pb.send.mockRejectedValueOnce(new ClientResponseError({ status: 404 }));
    users.listAuthMethods.mockResolvedValueOnce({
      password: { enabled: true, identityFields: ["email"] },
      oauth2: { enabled: true, providers: [{ name: "oidc" }, { name: "github" }] },
    });
    expect(await client.getMethods()).toMatchObject({
      providers: { oidc: true, github: true },
      email_password: true,
      signup: true,
    });
  });

  it("coalesces concurrent in-flight getMethods calls across sibling mounts", async () => {
    const { pb, client } = fakePb();
    let resolveSend!: (value: PublicMethods) => void;
    pb.send.mockImplementationOnce(
      () =>
        new Promise<PublicMethods>((resolve) => {
          resolveSend = resolve;
        }),
    );
    const c1 = new AbortController();
    const c2 = new AbortController();
    const p1 = client.getMethods(c1.signal);
    const p2 = client.getMethods(c2.signal);
    expect(pb.send).toHaveBeenCalledTimes(1);
    c1.abort();
    resolveSend(METHODS);
    await expect(p1).rejects.toThrow(/Aborted/);
    await expect(p2).resolves.toMatchObject(METHODS);
  });

  it("remembers the last popup and email sign-in, and forgets it on request", async () => {
    const { client } = fakePb();
    stubPopup();
    await client.signInWithProvider("github");
    expect(client.readRememberedLogin()).toEqual({ email: "ada@example.com", provider: "github" });
    await client.signInWithEmail("ada@example.com", "pw123456");
    expect(JSON.parse(localStorage.getItem("pbauth.lastLogin")!)).toEqual({
      email: "ada@example.com",
      provider: "email",
    });
    client.saveRememberedLogin(null);
    expect(client.readRememberedLogin()).toBeNull();
  });

  it("treats blocked or malformed storage as nothing remembered", async () => {
    const { pb } = fakePb();
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {},
    } as unknown as Storage;
    const client = createPBAuthClient(pb as unknown as PocketBase, { storage: blocked });
    expect(client.readRememberedLogin()).toBeNull();
    await expect(client.signInWithEmail("ada@example.com", "pw123456")).resolves.toBe(AUTH);

    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    expect(createPBAuthClient(pb as unknown as PocketBase).readRememberedLogin()).toBeNull();
    vi.restoreAllMocks();
    localStorage.setItem("pbauth.lastLogin", "{not json");
    expect(createPBAuthClient(pb as unknown as PocketBase).readRememberedLogin()).toBeNull();
    localStorage.setItem("pbauth.lastLogin", JSON.stringify({ email: "a@b.c", provider: "myspace" }));
    expect(createPBAuthClient(pb as unknown as PocketBase).readRememberedLogin()).toBeNull();
  });

  it("runs the email flows through the PocketBase SDK", async () => {
    const { users, client } = fakePb();
    await client.signUpWithEmail("ada@example.com", "pw123456", "Ada");
    expect(users.create).toHaveBeenCalledWith(
      { email: "ada@example.com", password: "pw123456", passwordConfirm: "pw123456", name: "Ada" },
      expect.anything(),
    );
    expect(users.requestVerification).toHaveBeenCalledWith("ada@example.com", expect.anything());
    await client.confirmPasswordReset("tok", "newpw123");
    expect(users.confirmPasswordReset).toHaveBeenCalledWith("tok", "newpw123", "newpw123", expect.anything());
  });

  it("supports AccountProof.meta, connectSocialAccount extra, providerScopes, and OTP client routes", async () => {
    const { pb, users } = fakePb();
    const usersAny = users as unknown as Record<string, unknown>;
    usersAny.requestOTP = vi.fn(async () => ({ otpId: "pb-otp-1" }));
    usersAny.authWithOTP = vi.fn(async () => AUTH);
    users.authWithOAuth2.mockResolvedValueOnce({
      ...AUTH,
      meta: { proof: "pr-meta", owner: "", provider: "google", email: "ada@gmail.com", workspace: "acme" },
    });
    const popup = { closed: false, close: vi.fn(), location: { href: "" } };
    vi.stubGlobal(
      "open",
      vi.fn(() => popup),
    );

    const client = createPBAuthClient(pb as unknown as PocketBase, {
      flow: "popup",
      providerScopes: { google: ["openid", "email", "https://www.googleapis.com/auth/drive.readonly"] },
    });

    const proof = await client.proveSocialAccount("google");
    expect(proof).toEqual({
      proof: "pr-meta",
      owner: "",
      provider: "google",
      email: "ada@gmail.com",
      meta: { workspace: "acme" },
    });
    expect(users.authWithOAuth2).toHaveBeenLastCalledWith(
      expect.objectContaining({
        provider: "google",
        scopes: ["openid", "email", "https://www.googleapis.com/auth/drive.readonly"],
      }),
    );

    pb.send.mockResolvedValueOnce(AUTH);
    await client.connectSocialAccount("pr-meta", { extra: { label: "Work" } });
    expect(pb.send).toHaveBeenLastCalledWith("/api/auth/accounts/connect", {
      method: "POST",
      body: { proof: "pr-meta", currentProof: "", merge: false, extra: { label: "Work" } },
      requestKey: null,
    });

    pb.send.mockResolvedValueOnce({ otpId: "v-1" });
    expect(await client.requestEmailVerificationOTP("ada@example.com")).toEqual({ otpId: "v-1" });
    expect(pb.send).toHaveBeenLastCalledWith("/api/auth/otp/verify/request", {
      method: "POST",
      body: { email: "ada@example.com" },
      requestKey: null,
    });

    pb.send.mockResolvedValueOnce(AUTH);
    await client.confirmEmailVerificationOTP("v-1", "123456", "pw");
    expect(pb.send).toHaveBeenLastCalledWith("/api/auth/otp/verify/confirm", {
      method: "POST",
      body: { otpId: "v-1", code: "123456", password: "pw" },
      requestKey: null,
    });

    pb.send.mockResolvedValueOnce({ otpId: "r-1" });
    expect(await client.requestPasswordResetOTP("ada@example.com")).toEqual({ otpId: "r-1" });
    expect(pb.send).toHaveBeenLastCalledWith("/api/auth/otp/reset/request", {
      method: "POST",
      body: { email: "ada@example.com" },
      requestKey: null,
    });

    pb.send.mockResolvedValueOnce(AUTH);
    await client.confirmPasswordResetOTP("r-1", "654321", "newpw123");
    expect(pb.send).toHaveBeenLastCalledWith("/api/auth/otp/reset/confirm", {
      method: "POST",
      body: { otpId: "r-1", code: "654321", password: "newpw123" },
      requestKey: null,
    });

    expect(await client.requestOTP("ada@example.com")).toEqual({ otpId: "pb-otp-1" });
    await client.signInWithOTP("pb-otp-1", "112233");
    expect(usersAny.authWithOTP).toHaveBeenCalledWith("pb-otp-1", "112233", { requestKey: null });
  });

  it("lists, connects and disconnects accounts through the pbauth routes", async () => {
    const { pb, client } = fakePb();
    pb.send.mockResolvedValueOnce({
      accounts: [{ id: "x", provider: "huggingface", email: "" }],
      providers: { chatgpt: true },
      max_per_provider: { google: 2 },
    });
    expect(await client.listConnectedAccounts()).toEqual({
      accounts: [{ id: "x", provider: "oidc", email: "" }],
      providers: { oidc2: true },
      max_per_provider: { google: 2 },
    });
    pb.send.mockResolvedValueOnce(AUTH);
    await client.connectSocialAccount("p2", { currentProof: "p1" });
    expect(pb.send).toHaveBeenLastCalledWith("/api/auth/accounts/connect", {
      method: "POST",
      body: { proof: "p2", currentProof: "p1", merge: true },
      requestKey: null,
    });
    expect(pb.authStore.save).toHaveBeenCalledWith(AUTH.token, AUTH.record);
    pb.send.mockResolvedValueOnce(null);
    await client.disconnectSocialAccount("a/b");
    expect(pb.send).toHaveBeenLastCalledWith("/api/auth/accounts/a%2Fb", { method: "DELETE", requestKey: null });
    expect(client.currentUserId()).toBe("me");
  });

  it("remembers auth.meta.email on multi-account popup login and falls back when meta.email is blank", async () => {
    const { users, client } = fakePb();
    stubPopup();
    users.authWithOAuth2.mockResolvedValueOnce({
      token: "t",
      record: { ...AUTH.record, email: "akyon@ee.bilkent.edu.tr" },
      meta: { email: "fatihcagatayakyon@gmail.com" },
    });
    await client.signInWithProvider("google");
    expect(client.readRememberedLogin()).toEqual({
      email: "fatihcagatayakyon@gmail.com",
      provider: "google",
    });

    users.authWithOAuth2.mockResolvedValueOnce({
      token: "t",
      record: { ...AUTH.record, email: "akyon@ee.bilkent.edu.tr" },
      meta: { email: "   " },
    });
    await client.signInWithProvider("google");
    expect(client.readRememberedLogin()).toEqual({
      email: "akyon@ee.bilkent.edu.tr",
      provider: "google",
    });
  });

  it("self-heals stale remembered logins in listConnectedAccounts and clears matching ones on disconnect", async () => {
    const { pb, client } = fakePb();

    // 1. Repairs stale remembered login when exactly 1 link of that provider exists with an email.
    client.saveRememberedLogin({ email: "akyon@ee.bilkent.edu.tr", provider: "google" });
    pb.send.mockResolvedValueOnce({
      accounts: [{ id: "g1", provider: "google", email: "fatihcagatayakyon@gmail.com" }],
      providers: { google: true },
    });
    await client.listConnectedAccounts();
    expect(client.readRememberedLogin()).toEqual({
      email: "fatihcagatayakyon@gmail.com",
      provider: "google",
    });

    // 2. Clears stale remembered login when 2 links of that provider exist and none matches.
    client.saveRememberedLogin({ email: "akyon@ee.bilkent.edu.tr", provider: "google" });
    pb.send.mockResolvedValueOnce({
      accounts: [
        { id: "g1", provider: "google", email: "ada@gmail.com" },
        { id: "g2", provider: "google", email: "fatih@gmail.com" },
      ],
      providers: { google: true },
    });
    await client.listConnectedAccounts();
    expect(client.readRememberedLogin()).toBeNull();

    // 3. Clears stale remembered login when that provider is no longer linked.
    client.saveRememberedLogin({ email: "akyon@ee.bilkent.edu.tr", provider: "google" });
    pb.send.mockResolvedValueOnce({
      accounts: [{ id: "h1", provider: "github", email: "ada@github.com" }],
      providers: { google: true, github: true },
    });
    await client.listConnectedAccounts();
    expect(client.readRememberedLogin()).toBeNull();

    // 4. Keeps remembered login when the provider link has no shared email or when email is the remembered method.
    client.saveRememberedLogin({ email: "ada@hf.co", provider: "huggingface" });
    pb.send.mockResolvedValueOnce({
      accounts: [{ id: "hf1", provider: "oidc", email: "" }],
      providers: { oidc: true },
    });
    await client.listConnectedAccounts();
    expect(client.readRememberedLogin()).toEqual({ email: "ada@hf.co", provider: "huggingface" });

    client.saveRememberedLogin({ email: "ada@example.com", provider: "email" });
    pb.send.mockResolvedValueOnce({ accounts: [], providers: {} });
    await client.listConnectedAccounts();
    expect(client.readRememberedLogin()).toEqual({ email: "ada@example.com", provider: "email" });

    // 5. disconnectSocialAccount clears matching remembered login (case-insensitive) and leaves non-matching ones.
    pb.send.mockResolvedValueOnce({
      accounts: [
        { id: "g1", provider: "google", email: "fatihcagatayakyon@gmail.com" },
        { id: "h1", provider: "github", email: "ada@github.com" },
      ],
      providers: { google: true, github: true },
    });
    await client.listConnectedAccounts();
    client.saveRememberedLogin({ email: "FATIHcagatayakyon@gmail.com", provider: "google" });

    pb.send.mockResolvedValueOnce(null);
    await client.disconnectSocialAccount("h1");
    expect(client.readRememberedLogin()).toEqual({
      email: "FATIHcagatayakyon@gmail.com",
      provider: "google",
    });

    pb.send.mockResolvedValueOnce(null);
    await client.disconnectSocialAccount("g1");
    expect(client.readRememberedLogin()).toBeNull();
  });
});

describe("same-tab redirect flow", () => {
  function redirectPb() {
    const pb = {
      collection: vi.fn(() => ({ authWithOAuth2: vi.fn(), authWithPassword: vi.fn(async () => AUTH) })),
      send: vi.fn(async (path: string, _options?: unknown): Promise<unknown> =>
        path.endsWith("/methods") ? METHODS : AUTH,
      ),
      cancelRequest: vi.fn(),
      authStore: { record: { id: "me" }, save: vi.fn() },
    };
    return { pb, client: createPBAuthClient(pb as unknown as PocketBase) };
  }
  const exchanges = (pb: ReturnType<typeof redirectPb>["pb"]) =>
    pb.send.mock.calls.filter(([path]) => path === "/api/auth/oauth/exchange");
  const proofReply = (owner: string, proof = "pr") => ({
    ...AUTH,
    meta: { proof, owner, provider: "oidc", email: "ada@hf.co" },
  });

  it("navigates this tab to the start route by default and never opens a popup", () => {
    const { assign, open, visited } = stubLocation("/signin?next=%2Fhome");
    const { client } = redirectPb();
    void client.signInWithProvider("google");
    expect(assign).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
    const url = visited();
    expect(url.pathname).toBe("/api/auth/oauth/google/start");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      return_to: "/signin?next=%2Fhome",
      mode: "login",
      prompt: "select_account",
    });

    void client.signInWithProvider("github", "ada@example.com");
    expect(Object.fromEntries(visited().searchParams)).toEqual({
      return_to: "/signin?next=%2Fhome",
      mode: "login",
      login_hint: "ada@example.com",
    });
    void client.signInWithProvider("apple", { returnTo: "https://evil.example/" });
    expect(visited().searchParams.get("return_to")).toBe("/signin?next=%2Fhome");
    void client.signInWithProvider("apple", { returnTo: "/after?x=1#top" });
    expect(visited().searchParams.get("return_to")).toBe("/after?x=1#top");
    expect(open).not.toHaveBeenCalled();
  });

  it("sends the remembered account as login_hint and lets every other button choose an account", () => {
    localStorage.setItem("pbauth.lastLogin", JSON.stringify({ email: "ada@gmail.com", provider: "google" }));
    const { visited } = stubLocation("/signin");
    const { client } = redirectPb();
    render(<AuthCard client={client} methods={METHODS} onAuthenticated={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with Google as ada@gmail.com" }));
    expect(visited().pathname).toBe("/api/auth/oauth/google/start");
    expect(Object.fromEntries(visited().searchParams)).toEqual({
      return_to: "/signin",
      mode: "login",
      login_hint: "ada@gmail.com",
    });
    cleanup();
    render(<AuthCard client={client} methods={METHODS} onAuthenticated={() => {}} />);
    type("Email", "typed@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(visited().searchParams.get("prompt")).toBe("select_account");
    expect(visited().searchParams.has("login_hint")).toBe(false);
  });

  it("starts a connect through the same tab and keeps a merge proof for the return", () => {
    const { visited } = stubLocation("/settings");
    const { client } = redirectPb();
    void client.proveSocialAccount("microsoft");
    expect(visited().pathname).toBe("/api/auth/oauth/microsoft/start");
    expect(Object.fromEntries(visited().searchParams)).toEqual({
      return_to: "/settings",
      mode: "connect",
      prompt: "select_account",
    });
    void client.proveSocialAccount("google", { emailHint: "ada@gmail.com", mergeProof: "theirs" });
    expect(visited().searchParams.get("login_hint")).toBe("ada@gmail.com");
    expect(sessionStorage.getItem("pbauth.pendingMerge")).toBe("theirs");
  });

  it("signs in once under StrictMode, remembers the account and cleans the URL", async () => {
    const { pb, client } = redirectPb();
    window.history.replaceState(
      null,
      "",
      "/signin?keep=1#section&pbauth_ticket=T-strict&pbauth_mode=login&pbauth_provider=google",
    );
    const onAuthenticated = vi.fn();
    render(
      <StrictMode>
        <AuthCard client={client} methods={METHODS} onAuthenticated={onAuthenticated} />
      </StrictMode>,
    );
    expect(here()).toBe("/signin?keep=1#section");
    expect(screen.getByRole("status").textContent).toMatch(/Signing you in/);
    await waitFor(() => expect(onAuthenticated).toHaveBeenCalledWith(AUTH.record));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onAuthenticated).toHaveBeenCalledOnce();
    expect(exchanges(pb)).toEqual([
      ["/api/auth/oauth/exchange", { method: "POST", body: { ticket: "T-strict" }, requestKey: null }],
    ]);
    expect(pb.authStore.save).toHaveBeenCalledWith(AUTH.token, AUTH.record);
    expect(client.readRememberedLogin()).toEqual({ email: "ada@example.com", provider: "google" });
  });

  it("shares one exchange per ticket across repeated calls", async () => {
    const { pb, client } = redirectPb();
    const href = "http://localhost:3000/#pbauth_ticket=T-twice&pbauth_mode=login&pbauth_provider=github";
    const [first, second] = await Promise.all([client.completeRedirect(href), client.completeRedirect(href)]);
    expect(first).toBe(second);
    expect(first).toMatchObject({ kind: "login", provider: "github" });
    expect(exchanges(pb)).toHaveLength(1);
    expect(await client.completeRedirect("http://localhost:3000/plain")).toEqual({ kind: "none" });
  });

  it("explains a cancelled, expired or failed return and strips only the pbauth keys", async () => {
    const { client } = redirectPb();
    window.history.replaceState(null, "", "/signin?auth_error=cancelled&auth_provider=github&keep=1");
    render(
      <StrictMode>
        <AuthCard client={client} methods={METHODS} onAuthenticated={() => {}} />
      </StrictMode>,
    );
    expect(here()).toBe("/signin?keep=1");
    expect((await screen.findByRole("alert")).textContent).toBe("GitHub sign-in was cancelled. Nothing changed.");
    expect(await client.completeRedirect("http://localhost:3000/?auth_error=expired")).toMatchObject({
      kind: "error",
      reason: "expired",
      message: "Provider sign-in took too long and expired. Try again.",
    });
    expect(await client.completeRedirect("http://localhost:3000/?auth_error=nope&auth_provider=oidc2")).toMatchObject({
      reason: "failed",
      provider: "chatgpt",
    });
  });

  it("reports a ticket the server refused instead of throwing", async () => {
    const { pb, client } = redirectPb();
    pb.send.mockRejectedValueOnce(
      new ClientResponseError({ status: 400, response: { message: "Sign-in session expired. Please try again." } }),
    );
    expect(await client.completeRedirect("http://localhost:3000/#pbauth_ticket=T-old&pbauth_provider=google")).toEqual({
      kind: "error",
      reason: "failed",
      provider: "google",
      message: "Sign in with Google didn’t finish. Sign-in session expired. Please try again.",
    });
  });

  it("connects a proved account of the current user without switching the session first", async () => {
    const { pb, client } = redirectPb();
    pb.send.mockImplementation(async (path: string) => (path.endsWith("/exchange") ? proofReply("") : AUTH));
    const result = await client.completeRedirect(
      "http://localhost:3000/settings#pbauth_ticket=C-own&pbauth_mode=connect&pbauth_provider=huggingface",
    );
    expect(result).toEqual({
      kind: "connect",
      proof: { proof: "pr", owner: "", provider: "huggingface", email: "ada@hf.co" },
      conflict: false,
    });
    expect(pb.send).toHaveBeenLastCalledWith("/api/auth/accounts/connect", {
      method: "POST",
      body: { proof: "pr", currentProof: "", merge: false },
      requestKey: null,
    });
    expect(pb.authStore.save).toHaveBeenCalledOnce();
  });

  it("returns a conflict for an account owned by someone else and saves nothing", async () => {
    const { pb, client } = redirectPb();
    pb.send.mockImplementation(async () => proofReply("other"));
    const result = await client.completeRedirect(
      "http://localhost:3000/#pbauth_ticket=C-other&pbauth_mode=connect&pbauth_provider=huggingface",
    );
    expect(result).toMatchObject({ kind: "connect", conflict: true, proof: { owner: "other" } });
    expect(pb.send).toHaveBeenCalledOnce();
    expect(pb.authStore.save).not.toHaveBeenCalled();
  });

  it("combines both accounts when the return proves one of the current account's own sign-ins", async () => {
    const { pb, client } = redirectPb();
    sessionStorage.setItem("pbauth.pendingMerge", "theirs");
    pb.send.mockImplementation(async (path: string) => (path.endsWith("/exchange") ? proofReply("me", "mine") : AUTH));
    const result = await client.completeRedirect(
      "http://localhost:3000/#pbauth_ticket=C-merge&pbauth_mode=connect&pbauth_provider=google",
    );
    expect(result).toMatchObject({ kind: "connect", conflict: false, merged: true });
    expect(pb.send).toHaveBeenLastCalledWith("/api/auth/accounts/connect", {
      method: "POST",
      body: { proof: "theirs", currentProof: "mine", merge: true },
      requestKey: null,
    });
    expect(sessionStorage.getItem("pbauth.pendingMerge")).toBeNull();
  });

  it("does nothing on return in popup mode", async () => {
    const { pb } = redirectPb();
    const client = createPBAuthClient(pb as unknown as PocketBase, { flow: "popup" });
    window.history.replaceState(null, "", "/#pbauth_ticket=T-popup&pbauth_mode=login");
    expect(await client.completeRedirect()).toEqual({ kind: "none" });
    expect(pb.send).not.toHaveBeenCalled();
    expect(here()).toBe("/#pbauth_ticket=T-popup&pbauth_mode=login");
  });

  it("remembers auth.meta.email instead of auth.record.email in redirect login", async () => {
    const { pb, client } = redirectPb();
    pb.send.mockResolvedValueOnce({
      token: "t",
      record: { ...AUTH.record, email: "akyon@ee.bilkent.edu.tr" },
      meta: { email: "fatihcagatayakyon@gmail.com" },
    });
    const res = await client.completeRedirect(
      "http://localhost:3000/#pbauth_ticket=T-multi-login&pbauth_mode=login&pbauth_provider=google",
    );
    expect(res).toMatchObject({ kind: "login", provider: "google" });
    expect(client.readRememberedLogin()).toEqual({
      email: "fatihcagatayakyon@gmail.com",
      provider: "google",
    });
  });

  it("clears pendingMerge on non-merge actions and rejects unowned or wrong-owner proofs during merge", async () => {
    const { visited } = stubLocation("/settings");
    const { pb, client } = redirectPb();

    // proveSocialAccount without mergeProof clears stale pbauth.pendingMerge.
    sessionStorage.setItem("pbauth.pendingMerge", "stale-merge");
    void client.proveSocialAccount("google");
    expect(visited().pathname).toBe("/api/auth/oauth/google/start");
    expect(sessionStorage.getItem("pbauth.pendingMerge")).toBeNull();

    // completeRedirect with mode=login clears stale pbauth.pendingMerge.
    sessionStorage.setItem("pbauth.pendingMerge", "stale-merge");
    await client.completeRedirect(
      "http://localhost:3000/#pbauth_ticket=T-clear-login&pbauth_mode=login&pbauth_provider=google",
    );
    expect(sessionStorage.getItem("pbauth.pendingMerge")).toBeNull();

    // completeRedirect with auth_error clears stale pbauth.pendingMerge.
    sessionStorage.setItem("pbauth.pendingMerge", "stale-merge");
    await client.completeRedirect("http://localhost:3000/?auth_error=cancelled&auth_provider=google");
    expect(sessionStorage.getItem("pbauth.pendingMerge")).toBeNull();

    // completeRedirect with pendingMerge rejects an unowned proof (owner: "") instead of connecting it.
    sessionStorage.setItem("pbauth.pendingMerge", "theirs");
    pb.send.mockResolvedValueOnce(proofReply("", "unowned"));
    const unowned = await client.completeRedirect(
      "http://localhost:3000/#pbauth_ticket=C-merge-unowned&pbauth_mode=connect&pbauth_provider=google",
    );
    expect(unowned).toEqual({
      kind: "error",
      reason: "failed",
      provider: "google",
      message: "Choose a sign-in connected to your current account. Nothing changed.",
    });
    expect(sessionStorage.getItem("pbauth.pendingMerge")).toBeNull();
    expect(pb.send).toHaveBeenCalledTimes(2);

    // completeRedirect with pendingMerge rejects a proof owned by another user instead of returning conflict.
    sessionStorage.setItem("pbauth.pendingMerge", "theirs");
    pb.send.mockResolvedValueOnce(proofReply("other", "someone-else"));
    const wrongOwner = await client.completeRedirect(
      "http://localhost:3000/#pbauth_ticket=C-merge-wrong&pbauth_mode=connect&pbauth_provider=google",
    );
    expect(wrongOwner).toEqual({
      kind: "error",
      reason: "failed",
      provider: "google",
      message: "Choose a sign-in connected to your current account. Nothing changed.",
    });
    expect(sessionStorage.getItem("pbauth.pendingMerge")).toBeNull();
    expect(pb.send).toHaveBeenCalledTimes(3);
  });
});

describe("demo playground", () => {
  it("connects a second Google, unlinks one and combines accounts on a conflict", async () => {
    render(<App />);
    const wait = { timeout: 4000 };
    fireEvent.click(await screen.findByRole("button", { name: "Connect another Google account" }, wait));
    expect((await screen.findByText(/^Connected Google/, {}, wait)).textContent).toMatch(/ada\+2@google\.example/);
    fireEvent.click(screen.getByRole("button", { name: "Unlink Google ada@gmail.com…" }));
    fireEvent.click(screen.getByRole("button", { name: "Unlink Google ada@gmail.com" }));
    await screen.findByText(/^Unlinked Google/, {}, wait);
    expect(screen.queryByText("ada@gmail.com")).toBeNull();

    fireEvent.click(screen.getByLabelText("Next connect belongs to another account"));
    fireEvent.click(screen.getByRole("button", { name: "Connect Microsoft account" }));
    const dialog = await screen.findByRole("dialog", { name: "Combine accounts" }, wait);
    fireEvent.click(within(dialog).getAllByRole("button", { name: /^Confirm with/ })[0]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), wait);
    const connected = screen.getByRole("region", { name: "Connected" });
    expect(within(connected).getByText("Microsoft")).toBeTruthy();
  }, 15000);
});
