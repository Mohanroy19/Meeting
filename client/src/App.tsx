import { useEffect } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import ConnectivityDebugPanel, {
  isConnectivityDebugEnabled,
} from "./components/ConnectivityDebugPanel";
import { getAppName } from "./lib/config";
import LandingPage from "./pages/LandingPage";
import RoomPage from "./pages/RoomPage";

export default function App() {
  useEffect(() => {
    document.title = getAppName();
  }, []);

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/room/:roomId" element={<RoomPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      {isConnectivityDebugEnabled() ? <ConnectivityDebugPanel /> : null}
    </BrowserRouter>
  );
}
