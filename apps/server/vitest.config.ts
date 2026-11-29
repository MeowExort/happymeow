import { defineConfig } from 'vitest/config';

// Все тесты работают с одной тестовой базой, поэтому файлы идут по очереди.
export default defineConfig({ test: { fileParallelism: false } });
