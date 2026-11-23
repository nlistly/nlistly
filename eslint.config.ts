import { globalIgnores } from "eslint/config";
import { defineConfigWithVueTs, vueTsConfigs } from "@vue/eslint-config-typescript";
import pluginVue from "eslint-plugin-vue";
import skipFormatting from "eslint-config-prettier/flat";

export default defineConfigWithVueTs(
  {
    name: "app/files-to-lint",
    files: ["**/*.{vue,ts,mts,cts,tsx,js,mjs,cjs}"],
  },
  globalIgnores([
    "**/node_modules/**",
    "**/dist/**",
    "**/dist-ssr/**",
    "**/coverage/**",
    "**/.hermes/**",

    "**/drizzle-postgresql/**",

    "server/installation/**",
    ".env",
    ".env.*",
  ]),
  ...pluginVue.configs["flat/essential"],
  vueTsConfigs.recommended,
  {
    name: "app/unused-bindings",
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],
    },
  },
  {
    name: "app/page-names",
    files: ["**/src/pages/**/*.vue", "**/src/app/Root.vue"],
    rules: { "vue/multi-word-component-names": "off" },
  },
  skipFormatting
);
