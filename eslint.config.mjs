import firebaseRulesPlugin from "@firebase/eslint-plugin-security-rules";

export default [
  {
    ignores: ["node_modules/**", "dist/**", ".playwright-cli/**"],
  },
  firebaseRulesPlugin.configs["flat/recommended"],
  {
    files: ["js/**/*.js"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: {
        document: "readonly",
        fetch: "readonly",
        history: "readonly",
        IntersectionObserver: "readonly",
        location: "readonly",
        setInterval: "readonly",
        window: "readonly",
      },
    },
    rules: {
      "no-undef": "error",
    },
  },
];
