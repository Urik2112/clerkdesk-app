import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// GitHub Pages обслуживает проект по пути /clerkdesk-app/
export default defineConfig({
  base: "/clerkdesk-app/",
  plugins: [react()],
  build: { target: "es2020", sourcemap: false },
});
