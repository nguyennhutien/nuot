import parser from "@typescript-eslint/parser";
import redos from "eslint-plugin-redos";

export default [
    {
        files: ["src/**/*.ts"],
        languageOptions: { parser },
        linterOptions: { noInlineConfig: true },
        plugins: { redos },
        rules: { "redos/no-vulnerable": "error" },
    },
];
