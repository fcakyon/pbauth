import { StrictMode } from "react";
import { renderToString } from "react-dom/server";
import { LandingApp } from "./LandingApp";

/** renderLanding renders the pbauth landing page HTML for static SSR publishing. */
export function renderLanding(): string {
  return renderToString(
    <StrictMode>
      <LandingApp />
    </StrictMode>,
  );
}
