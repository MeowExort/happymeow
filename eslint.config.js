import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/src-tauri/target/**',
      '**/src-tauri/gen/**',
      'apps/desktop/public/cat/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
);
