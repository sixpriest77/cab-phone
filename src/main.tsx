import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { CabApp } from "@/components/cab/shell";
import { savedLang, setLang } from "@/i18n/lang";
import "./styles.css";

const show = () =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <CabApp />
    </StrictMode>,
  );

const lang = savedLang();
// Never wait long for a language: without it the app opens in English.
if (lang === "en") show();
else void Promise.race([setLang(lang), new Promise((done) => setTimeout(done, 4000))]).then(show);
