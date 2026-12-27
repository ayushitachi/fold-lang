import { JSDOM } from "jsdom";

// Vitest's own jsdom environment replaces Uint8Array, which esbuild cannot work with.
const { window } = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true });
for (const name of ["window", "document", "Event", "HTMLInputElement", "HTMLSelectElement", "HTMLElement"] as const) {
  Object.defineProperty(globalThis, name, { value: name === "window" ? window : (window as any)[name], configurable: true });
}
