import { defineConfig } from 'vitest/config'
import { envDeTest } from './tests/env-test'
export default defineConfig({ test: { environment: 'node', env: envDeTest, include: ['tests/hseq-gestion.test.ts'] } })
