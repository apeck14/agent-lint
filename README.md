# ⚡ agent-lint

[![npm version](https://img.shields.io/npm/v/@apeck14/agent-lint)](https://www.npmjs.com/package/@apeck14/agent-lint)
[![CI](https://github.com/apeck14/agent-lint/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/apeck14/agent-lint/actions/workflows/ci.yml)

**Fast linting and formatting for JavaScript and TypeScript.** Check just the files you edited.
Related findings share one explanation, keeping the report short for you and your coding agent.

```console
$ npx agent-lint check src/cart.ts
src/cart.ts [eslint/prefer-const]
  1:12 `price` is never reassigned. Use `const` instead.
  2:12 `tax` is never reassigned.

$ npx agent-lint fix src/cart.ts
fix: clean
```

## Why switch from ESLint and Prettier?

One dev dependency runs Oxlint, Oxfmt and your optional type check in parallel. The React and Next.js
presets catch conditional calls to Hooks. The Jest and Vitest presets flag stray `test.only` calls.

| Lint and check formatting         | agent-lint | ESLint + Prettier in parallel |
| --------------------------------- | ---------: | ----------------------------: |
| `src/cli.ts`                      | **221 ms** |                        747 ms |
| All 17 TypeScript files in `src/` | **227 ms** |                        923 ms |

<details>
<summary>Benchmark setup and limits</summary>

Median of nine warm runs on [this repo's source](https://github.com/apeck14/agent-lint/tree/9d540855069df06756e20c863158981d5407b2ef/src)
with Node 24 on Windows. Timings include CLI startup and exclude package managers, caches and type checking.
Both setups passed. We used agent-lint 1.1.0 defaults, ESLint 10.17 and typescript-eslint 8.76 recommended
rules with an underscore exemption for unused bindings, and Prettier 3.10.3 with matching style options.
The rule sets differ.

</details>

## Get started

Preview setup at the project or workspace root with **Node.js 22.18+**.

```sh
npx @apeck14/agent-lint@latest init --dry-run
```

Remove `--dry-run` to apply. `init` detects npm, pnpm, Yarn or Bun and adds missing configs and scripts.
It preserves custom scripts and prints alternatives like `agent:check`. Git settings and agent instructions stay untouched.

| Task                                                  | With npm                         |
| ----------------------------------------------------- | -------------------------------- |
| Check staged, unstaged and untracked edits            | `npx agent-lint check --changed` |
| Fix one directory                                     | `npm run fix -- src`             |
| Check the project in CI                               | `npm run check`                  |
| Find unused files, exports and dependencies with Knip | `npm run deadcode`               |

**`fix` rewrites whole files.** By default it targets the entire project. Use `--changed`, paths or a
quoted glob like `"src/**/*.{ts,tsx}"` to avoid unrelated edits.

## Migration and configuration

Compare [ESLint rules and plugins](https://oxc.rs/docs/guide/usage/linter/migrate-from-eslint),
[Prettier output](https://oxc.rs/docs/guide/usage/formatter/migrate-from-prettier) and ignores before
retiring either tool. Keep ESLint for any rules you still need. To phase in stricter checks, use
`rules: { 'typescript/no-explicit-any': 'warn' }` in `createOxlintConfig`. Warnings pass by default.

<details>
<summary>Upgrades, workspaces and formatting defaults</summary>

- Install approved versions and upgrades through your package manager. `init` keeps existing dependency declarations.
  If 1.0 added a block to `AGENTS.md`, check it for outdated commands.
- Setup detects frameworks and test runners at the root. Check presets for dependencies declared only in child packages.
- `build`, `coverage`, `dist`, `out`, `output` and `vendor` are skipped at the root and directly under `apps/*`
  and `packages/*`. Source like `src/output` is checked. To restore `coverage`, set `ignores: ['!coverage/**']`
  in both config factories.
- Formatting preserves import and `package.json` key order. Line endings follow `.editorconfig` or default to LF.
  Enable Tailwind sorting with `tailwind: true` or Svelte with `format: { svelte: true }` in `createOxfmtConfig`.

</details>

<details>
<summary>TypeScript and type-aware linting</summary>

File filters never narrow `--typecheck`. `init` enables it for a `typecheck` script or local TypeScript
with a root config. For project references, provide a script that checks each project.
A root `tsc --noEmit` can miss referenced projects.

Custom scripts run through your package manager. Plain `tsc --noEmit` without hooks runs directly with
declared local TypeScript 5.6+ and `tsconfig.json`, overriding `noCheck`.

For [type-aware rules](https://oxc.rs/docs/guide/usage/linter/type-aware) like `typescript/no-floating-promises`,
install `oxlint-tsgolint@7.1.2000` as a root dev dependency, add `typeAware: true` to `createOxlintConfig`
and run `agent-lint doctor`. Keep `--typecheck` for compiler errors.

</details>

<details>
<summary>Pull requests, GitHub Actions and JSON</summary>

`--changed` skips commits. Use `agent-lint check --since <ref>` for branch changes plus local edits.
Fetch enough history to find the merge base. GitHub Actions displays annotations unless you specify `--format`.

The preview spreads 50 findings across files and rules, prioritizing errors. Setup failures always appear.
Use `--format json --no-diagnostic-limit` for every location and full message.
Exit code `1` means a failed check and `2` means a usage or execution error.

</details>
