import { defineConfig } from "vite";
import { nativeDocumentCheck } from "./vite-native-check.mjs";

export default defineConfig({ plugins: [nativeDocumentCheck()], base: "./" });
