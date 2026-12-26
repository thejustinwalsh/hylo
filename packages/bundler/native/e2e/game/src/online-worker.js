import { online } from "./online.js";

// Vite writes a worker as a script, which has no await at its top.
online().then((result) => postMessage(result));
