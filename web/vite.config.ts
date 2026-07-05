import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The backend listens on 127.0.0.1:5000 and sends no CORS headers, so we proxy
// /api to localhost:5000 in dev. The frontend calls same-origin relative paths,
// which sidesteps CORS. Override the target with VITE_API_BASE (absolute URL).
export default defineConfig({
 plugins: [react(), tailwindcss()],
 server: {
 port: 5173,
 proxy: {
 "/api": {
 target: "http://localhost:5000",
 changeOrigin: true,
 },
 },
 },
});
