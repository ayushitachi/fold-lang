import react from "@vitejs/plugin-react";
import fold from "fold-lang/vite";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [fold(), react()] });
