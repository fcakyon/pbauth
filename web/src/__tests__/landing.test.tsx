import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderLanding } from "../landing/entry-server";
import { LandingApp } from "../landing/LandingApp";

beforeEach(() => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("LandingApp", () => {
  it("renders SSR HTML without errors", () => {
    const html = renderLanding();
    expect(html).toContain("PocketBase auth, minus the bloat.");
    expect(html).toContain("What pbauth adds to PocketBase");
    expect(html).toContain("What it costs to self-host auth");
  });

  it("switches from MCP to Consent without a loading flash", async () => {
    render(<LandingApp />);
    const stage = screen.getByRole("tablist", { name: "Interactive pbauth components" });
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Connect Claude", hidden: true })).toBeTruthy(),
    );

    fireEvent.click(within(stage).getByRole("tab", { name: "MCP" }));
    expect(screen.getByRole("heading", { name: "Connect an AI app" })).toBeTruthy();

    fireEvent.click(within(stage).getByRole("tab", { name: "Consent" }));
    expect(screen.queryByText("Checking connection request…")).toBeNull();
    expect(screen.getByRole("heading", { name: "Connect Claude" })).toBeTruthy();
  });

  it("shows LinkedAccounts in the Accounts tab and opens its compact + picker", async () => {
    render(<LandingApp />);
    const stage = screen.getByRole("tablist", { name: "Interactive pbauth components" });
    fireEvent.click(within(stage).getByRole("tab", { name: "Accounts" }));
    const addButton = await screen.findByRole("button", { name: "Add a sign-in" });
    expect(screen.queryByRole("region", { name: "Add a sign-in" })).toBeNull();
    fireEvent.click(addButton);
    expect(screen.getByRole("region", { name: "Add a sign-in" })).toBeTruthy();
  });

  it("renders feature matrix, unified cost chart, install toggle, and theme toggle", () => {
    render(<LandingApp />);
    expect(screen.getByText("go get github.com/fcakyon/pbauth")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "React" }));
    expect(screen.getByText("npm i pocketbase-auth pocketbase")).toBeTruthy();

    const matrixSection = screen.getByRole("heading", { name: "What pbauth adds to PocketBase" }).closest("section")!;
    expect(within(matrixSection).getByText("Sign-in in the same tab")).toBeTruthy();
    expect(within(matrixSection).getByText("Apple client secret renewal")).toBeTruthy();
    expect(within(matrixSection).getByText("Automatic")).toBeTruthy();
    expect(within(matrixSection).getByText("Manual")).toBeTruthy();

    const costSection = screen.getByRole("heading", { name: "What it costs to self-host auth" }).closest("section")!;
    expect(within(costSection).getByText("Idle RAM, 1 app")).toBeTruthy();
    expect(within(costSection).getByText("Idle RAM, 5 apps")).toBeTruthy();
    expect(within(costSection).getByText("Services to run")).toBeTruthy();
    expect(within(costSection).getByText("40–80× less than Supabase")).toBeTruthy();
    expect(within(costSection).getByText("1 process")).toBeTruthy();
    expect(within(costSection).getByText("7+ containers")).toBeTruthy();

    document.documentElement.classList.remove("dark");
    delete document.documentElement.dataset.theme;
    fireEvent.click(screen.getByRole("button", { name: "Toggle color theme" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Toggle color theme" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });
});
