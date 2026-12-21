import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { CabApp } from "@/components/cab/shell";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CabApp />
  </StrictMode>,
);
