import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Dev proxy keeps the browser on one origin, so the JWT never has to travel
 * in a URL and the backend's Origin validator sees localhost:5173.
 *
 * The /ws proxy also forwards Sec-WebSocket-Protocol; production Nginx must
 * do the same explicitly (see backend/config/asgi.py).
 */
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
      "/ws": {
        target: "ws://127.0.0.1:8000",
        ws: true,
        changeOrigin: true,
      },
    },
  },
});
