# Contributing

Thanks for your interest in contributing to the Zenmanage React Native SDK.

## Development Setup

You need Node.js 22.18 or later, or 24.11 or later. CI tests Node.js 22 and 24.

```bash
npm install
npm run validate
```

## Branching

- Create feature branches from `main`
- Keep pull requests focused and small
- Include tests for behavior changes

## Quality Requirements

Before opening a pull request:

```bash
npm run format
npm run lint
npm run type-check
npm run test:coverage
npm run build
```

## TypeScript 7

`tsc` (type-check) runs TypeScript 7, installed as the `@typescript/native` dev dependency. TypeScript 7 has no compiler API yet, so the tools that need one (typescript-eslint and the declaration build in tsup) get TypeScript 6 through `"typescript": "npm:@typescript/typescript6"`. That is why `package.json` has both. `npx tsc6` runs the TypeScript 6 compiler if you need to compare the two.

Generate the lockfile with npm 10 (what Node 22 ships). Both npm 10 and npm 11 install from it; a lockfile written by npm 11 can fail `npm ci` on npm 10.

## Testing Guidelines

- Add tests for all public API changes
- Add regression tests for bug fixes
- Keep coverage above configured thresholds

## Pull Request Checklist

- [ ] Code is formatted and lint-clean
- [ ] Type-check passes
- [ ] Tests pass with coverage
- [ ] README/docs are updated
- [ ] Changelog updated (if needed)

## Release Notes with Changesets

When your PR changes package behavior, add a changeset:

```bash
npm run changeset
```

This creates a file under `.changeset/` used by the automated release workflow.
