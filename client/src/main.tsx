import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";

// StrictMode is intentionally omitted: its development-only double effect
// invocation would acquire and release the camera/microphone twice when the
// room page mounts, triggering duplicate permission prompts.
createRoot(document.getElementById("root")!).render(<App />);
