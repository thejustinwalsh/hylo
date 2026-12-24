import { resolve } from "node:path";
import { checkNativeDocument, formatNativeDiagnostics } from "./native-check.mjs";

export function nativeDocumentCheck({ severity = "error" } = {}) {
  if (!["error", "warn"].includes(severity))
    throw new TypeError("Expected severity to be error or warn");
  let config;
  return {
    name: "hylo-native-document-check",
    apply: "build",
    configResolved(resolved) {
      config = resolved;
    },
    writeBundle: {
      order: "post",
      handler(output, bundle) {
        const root = resolve(output.dir ?? resolve(config.root, config.build.outDir));
        const documents = Object.values(bundle).filter(
          (asset) => asset.type === "asset" && asset.fileName.endsWith(".html"),
        );
        if (documents.length === 0)
          this[severity]("The native document check requires a Vite HTML build");
        for (const document of documents) {
          const diagnostics = checkNativeDocument(resolve(root, document.fileName), {
            root,
            base: config.base,
          });
          if (diagnostics.length) this[severity](formatNativeDiagnostics(diagnostics));
        }
      },
    },
  };
}
