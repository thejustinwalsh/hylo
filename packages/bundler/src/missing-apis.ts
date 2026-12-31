// Browser APIs that the native host lacks. verify-vite.ts checks the names in an app.
const missing = "The app does not have it.";
/** Browser APIs that the native host lacks, by their path from the global object. */
export const missingApis: Readonly<Record<string, string>> = {
  SharedWorker: missing + " Use Worker.",
  indexedDB: missing + " Use localStorage.",
  "caches.match": missing + " Open a named cache with caches.open and call match there.",
  "caches.has": missing + " Use caches.open.",
  "caches.keys": missing + " Keep track of cache names in the app.",
  "caches.delete": missing + " Open the cache with caches.open and delete entries there.",
  RTCPeerConnection: missing + " Use WebSocket.",
  WebTransport: missing + " Use WebSocket.",
  DOMParser: missing + " Set innerHTML of an element.",
  MediaRecorder: missing,
  MediaSource: missing,
  speechSynthesis: missing + " Use recorded audio.",
  Notification: missing,
  customElements: missing + " Use ordinary elements.",
  FontFace: missing + " Use @font-face.",
  VideoDecoder: missing,
  VideoEncoder: missing,
  ImageDecoder: missing + " Use createImageBitmap or an Image.",
  Path2D: missing + " Draw to a canvas in the build, or use an SVG.",
  EyeDropper: missing,
  showOpenFilePicker: missing + " Use an input with type=file.",
  showSaveFilePicker: missing + " Use localStorage, or copy the text to the clipboard.",
  "navigator.vibrate": missing,
  "navigator.serviceWorker": missing + " The app's files are already on the disk.",
  "navigator.share": missing,
  "navigator.wakeLock": missing,
  "navigator.mediaDevices": missing + " It cannot use the camera or microphone.",
  "navigator.mediaSession": missing,
  "navigator.permissions": missing,
  "navigator.storage": missing,
  "navigator.locks": missing,
  "navigator.requestMIDIAccess": missing,
  "navigator.xr": missing,
  "document.write": missing + " Set innerHTML of an element.",
  "document.startViewTransition": missing + " Use CSS transitions.",
  "document.execCommand": missing,
};

/** Methods of elements that no other common object has. */
export const missingMethods: Readonly<Record<string, string>> = {
  attachShadow: missing + " Use ordinary elements.",
  transferControlToOffscreen:
    missing + " Transfer a standalone OffscreenCanvas before calling getContext.",
  convertToBlob: missing + " Use createImageBitmap(canvas) to capture pixels.",
};
