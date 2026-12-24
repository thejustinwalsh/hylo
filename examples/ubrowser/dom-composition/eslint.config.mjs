import hylo from "./eslint-native-plugin.mjs";

export default [
  { files: ["**/*.{js,mjs}"], plugins: { hylo }, rules: { "hylo/native-runtime": "warn" } },
  {
    files: ["**/*.html"],
    plugins: { hylo },
    language: "hylo/html",
    rules: { "hylo/document-profile": "warn" },
  },
  {
    files: ["**/*.css"],
    plugins: { hylo },
    language: "hylo/css",
    rules: { "hylo/document-profile": "warn" },
  },
  { ignores: ["dist/**"] },
];
