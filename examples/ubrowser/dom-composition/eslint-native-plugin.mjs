import { TextSourceCodeBase, VisitNodeStep } from "@eslint/plugin-kit";
import nativeJsPlugin from "./native-js-plugin.mjs";
import { inspectNativeHtml, lintNativeCss } from "./native-check.mjs";

class NativeDocumentSource extends TextSourceCodeBase {
  traverse() {
    const target = this.ast;
    const args = [target];
    return [
      new VisitNodeStep({ target, phase: 1, args }),
      new VisitNodeStep({ target, phase: 2, args }),
    ];
  }
}

function language(kind) {
  return {
    fileType: "text",
    lineStart: 1,
    columnStart: 0,
    nodeTypeKey: "type",
    visitorKeys: { NativeDocument: [] },
    validateLanguageOptions(options) {
      if (Object.keys(options).length)
        throw new TypeError("This language has no configurable options");
    },
    parse(file) {
      const lines = file.body.split(/\r\n|[\n\r]/u);
      const loc = {
        start: { line: 1, column: 0 },
        end: { line: lines.length, column: lines.at(-1).length },
      };
      return { ok: true, ast: { type: "NativeDocument", kind, range: [0, file.body.length], loc } };
    },
    createSourceCode(file, { ast }) {
      return new NativeDocumentSource({ text: file.body, ast });
    },
  };
}

const documentProfile = {
  meta: {
    type: "problem",
    schema: [],
    messages: { profile: "{{code}} {{message}}" },
  },
  create(context) {
    return {
      NativeDocument(node) {
        const source = context.sourceCode.text;
        const file = context.filename;
        const findings =
          node.kind === "html"
            ? inspectNativeHtml(source, file).diagnostics
            : lintNativeCss(source, file);
        for (const { line, column, code, message } of findings) {
          context.report({
            loc: { start: { line, column: column - 1 } },
            messageId: "profile",
            data: { code, message },
          });
        }
      },
    };
  },
};

export default {
  ...nativeJsPlugin,
  languages: { html: language("html"), css: language("css") },
  rules: { ...nativeJsPlugin.rules, "document-profile": documentProfile },
};
