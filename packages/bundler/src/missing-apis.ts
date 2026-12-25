// Browser APIs that the native host lacks. verify-vite.ts checks the names in an app.
const missing = "The app does not have it.";
/** Browser APIs that the native host lacks, by their path from the global object. */
export const missingApis: Readonly<Record<string, string>> = {
  SharedWorker: missing + " Use Worker.",
  OffscreenCanvas: missing + " Use a canvas element.",
  indexedDB: missing + " Use localStorage.",
  caches: missing + " Load files with fetch.",
  RTCPeerConnection: missing + " Use WebSocket.",
  WebTransport: missing + " Use WebSocket.",
  EventSource: missing + " Use WebSocket.",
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
  DOMMatrix: missing + " Read the numbers of the transform.",
  EyeDropper: missing,
  showOpenFilePicker: missing + " It cannot choose a file.",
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
  "document.adoptedStyleSheets": missing + " Use a style element.",
};

/** Methods of elements that no other common object has. */
export const missingMethods: Readonly<Record<string, string>> = {
  attachShadow: missing + " Use ordinary elements.",
  transferControlToOffscreen: missing + " Draw on the canvas in the page.",
};
