# ⚡ agent-lint

[![npm version](https://img.shields.io/npm/v/@apeck14/agent-lint)](https://www.npmjs.com/package/@apeck14/agent-lint)
[![CI](https://github.com/apeck14/agent-lint/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/apeck14/agent-lint/actions/workflows/ci.yml)

One `check` script for Oxlint, Oxfmt, and optional project-wide type checking. Run `deadcode` separately
after changing modules or dependencies to find unused files, exports, and packages with Knip.

## Install or upgrade

Run from the project or workspace root with **Node.js 22.18+**. Append `--dry-run` to preview changes.

```sh
npx --yes @apeck14/agent-lint@latest init
```

`init` pins an exact dev dependency using your package manager. It preserves custom configs and scripts.
Use the script names it reports, such as `agent:check` when `check` is taken. In workspaces, verify framework
and test runner settings for tools declared only in child packages.

`init` can create `.gitattributes` and `CLAUDE.md`. To manage `AGENTS.md` yourself, put
`<!-- agent-lint:preserve -->` anywhere in it before running `init`.

## Keep fixes scoped

`npm run fix -- --changed` or `pnpm run fix --changed` fixes **whole files**, including staged, unstaged,
and untracked edits. An empty Git selection does nothing.

To avoid unrelated edits, pass paths or quoted file globs such as `agent-lint fix "src/**/*.{ts,tsx}"`.
Route segments like `[id]` are literal. Missing paths, unmatched globs and `!` exclusions fail before writes.

Even named imports can depend on initialization order. To opt back into sorting, use
`createOxfmtConfig({ format: { sortImports: { sortSideEffects: false } } })`.
Svelte formatting is opt-in via `format: { svelte: true }`.

## TypeScript

`check --typecheck` prefers your project's `typecheck` script. Otherwise it runs local TypeScript **5.6+**
against `tsconfig.json` or `jsconfig.json`, disabling emit and overriding `noCheck`. Paths and Git filters
only narrow linting and formatting. For project references, provide a root `typecheck` script that checks
every project. A root `tsc --noEmit` can miss referenced projects.

For [type-aware lint rules](https://oxc.rs/docs/guide/usage/linter/type-aware) such as
`typescript/no-floating-promises`, install `oxlint-tsgolint@7.1.2000` as a root dev dependency and add
`typeAware: true` to your existing `createOxlintConfig` options. Keep `--typecheck` for compiler errors.

## CI and automation

Run the full `check` script in CI. `--changed` skips commits. For a targeted check, use
`agent-lint check --since <ref>` with enough Git history to find the merge base. This includes local edits.

Exit code `1` means findings and `2` means a usage or execution error. The default preview spreads 50 findings
across files and rules, reserving space for compiler errors. Setup failures stay visible even if they exceed
`--max-diagnostics`. Agent text groups repeated findings. Use `--format json --no-diagnostic-limit` for every
location with its full message.
