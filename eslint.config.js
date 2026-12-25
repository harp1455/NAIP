// npm run lint (CI의 build 작업에서도 돌림) — 훅 규칙과 버려지는 Promise만 본다. 타입·안 쓰는 변수는 tsc가 맡는다.
// - rules-of-hooks, no-floating-promises: 실제로 앱이 멈추거나 오류를 놓치는 실수라 오류로 막는다
//   (부르고 기다리지 않는 Promise는 지금처럼 `void`를 붙여 일부러임을 적는다)
// - exhaustive-deps: 경고만. src의 eslint-disable-line react-hooks/exhaustive-deps 주석은 일부러 의존성을 뺀 곳이다
import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'

export default [
  { ignores: ['dist/**', 'android/**', 'node_modules/**', '.claude/**', 'public/**'] },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname }
    },
    linterOptions: { reportUnusedDisableDirectives: 'warn' },
    plugins: { 'react-hooks': reactHooks, '@typescript-eslint': tseslint.plugin },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      '@typescript-eslint/no-floating-promises': 'error'
    }
  },
  {
    // 훅이 아닌 지역 함수 use(표, 줄)가 React의 use()로 잘못 잡힌다
    files: ['src/backup/nais3/export.ts'],
    rules: { 'react-hooks/rules-of-hooks': 'off' }
  }
]
