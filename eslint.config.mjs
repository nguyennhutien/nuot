import js from "@eslint/js";
import parser from "@typescript-eslint/parser";
import unicorn from "eslint-plugin-unicorn";

export default [
    // `.ai/` holds gitignored agent notes; Biome skips it through `.gitignore`.
    { ignores: ["dist/**", ".ai/**"] },
    {
        files: ["**/*.{mjs,ts}"],
        languageOptions: {
            globals: { console: "readonly", process: "readonly" },
        },
        plugins: { unicorn },
        rules: {
            ...js.configs.recommended.rules,
            "unicorn/prefer-node-protocol": "error",
            "unicorn/throw-new-error": "error",
        },
    },
    {
        files: ["**/*.ts"],
        languageOptions: { parser },
        rules: { "no-undef": "off", "no-unused-vars": "off" },
    },
];
