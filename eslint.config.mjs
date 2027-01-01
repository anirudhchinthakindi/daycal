import { defineConfig, globalIgnores } from 'eslint/config';
import obsidianmd from 'eslint-plugin-obsidianmd';
import globals from 'globals';

export default defineConfig(
  globalIgnores(['node_modules', 'main.js', 'tests', '*.mjs', 'package.json', 'package-lock.json', 'tsconfig.json', 'versions.json', 'local*.json']),
  {
    languageOptions: {
      globals: globals.browser,
      parserOptions: { projectService: { allowDefaultProject: ['manifest.json'] }, tsconfigRootDir: import.meta.dirname, extraFileExtensions: ['.json'] },
    },
  },
  ...obsidianmd.configs.recommended,
);
