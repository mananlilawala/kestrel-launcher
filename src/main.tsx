import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import OverlayView from "./Overlay";
import { SocialProvider } from "./SocialProvider";
import "./styles.css";
import "./theme.css";
import "./redesign.css";

function AchievementToastView() {
  const params = new URLSearchParams(window.location.search);
  const title = params.get("title") ?? "Achievement Unlocked";
  const game = params.get("game") ?? "Kestrel";
  const icon = params.get("icon") ?? "";

  document.documentElement.classList.add("toast-window");

  return (
    <div className="ach-toast">
      <div className="ach-toast-icon">
        {icon ? (
          <img src={icon} alt="" />
        ) : (
          <span className="ach-toast-trophy" aria-hidden="true">★</span>
        )}
      </div>
      <div className="ach-toast-body">
        <span className="ach-toast-kicker">Achievement Unlocked · {game}</span>
        <span className="ach-toast-title">{title}</span>
      </div>
    </div>
  );
}

const params = new URLSearchParams(window.location.search);
const isToast = params.get("toast") === "1";
const isOverlay = params.get("overlay") === "1";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isToast ? (
      <AchievementToastView />
    ) : isOverlay ? (
      <OverlayView />
    ) : (
      <SocialProvider>
        <App />
      </SocialProvider>
    )}
  </StrictMode>
);
