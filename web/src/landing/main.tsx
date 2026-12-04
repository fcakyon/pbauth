import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { LandingApp } from "./LandingApp";
import "./landing.css";

const container = document.getElementById("root");
if (container) {
  const tree = (
    <StrictMode>
      <LandingApp />
    </StrictMode>
  );
  if (container.innerHTML.trim().length > 0) {
    hydrateRoot(container, tree);
  } else {
    createRoot(container).render(tree);
  }
}
