import { Navigate, Route, Routes } from "react-router-dom";

import { RequireAuth } from "./components/RequireAuth";
import { ChatHome } from "./pages/ChatHome";
import { ChatLayout } from "./pages/ChatLayout";
import { DMChat } from "./pages/DMChat";
import { GroupChat } from "./pages/GroupChat";
import { Login } from "./pages/Login";
import { RegisterPage } from "./pages/RegisterPage";

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route
        path="/chat"
        element={
          <RequireAuth>
            <ChatLayout />
          </RequireAuth>
        }
      >
        <Route index element={<ChatHome />} />
        <Route path="dm/:peerId" element={<DMChat />} />
        <Route path="group/:groupId" element={<GroupChat />} />
      </Route>
      <Route path="*" element={<Navigate to="/chat" replace />} />
    </Routes>
  );
}
