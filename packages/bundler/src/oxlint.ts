// An Oxlint and ESLint plugin that shows the gaps of a native app in the editor.
import { scriptGaps } from "./gaps.ts";

interface Context {
  readonly filename: string;
  readonly sourceCode: { readonly text: string };
  report(problem: { loc: { line: number; column: number }; message: string }): void;
}

const nativeApp = {
  meta: {
    type: "problem",
    docs: { description: "Report browser features that a native app cannot reproduce." },
    schema: [],
  },
  create: (context: Context) => ({
    Program() {
      for (const gap of scriptGaps(context.sourceCode.text, context.filename))
        context.report({
          loc: { line: gap.line, column: gap.column - 1 },
          message: `${gap.feature}: ${gap.advice}`,
        });
    },
  }),
};

export default { meta: { name: "hylo" }, rules: { "native-app": nativeApp } };
