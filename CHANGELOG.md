# Changelog

All notable changes to this project will be documented in this file.

## Unreleased

### Fixed

- `AsyncStorageCache.clear()` now also removes the rules that `@zenmanage/sdk` versions after 5.4.0 save under `zenmanage_rules_v3`. (ZEN-2781)

## 2.7.0

### Changed

- Foreground refreshes and interval refreshes now wait after a failed load. For 30 seconds, or `cacheTtl` if that is shorter, they make no request, and the provider refreshes once when the wait is over. Before, each of them made 3 more requests while the API was down, and called `onError` again. The wait follows any failed load: the preload, a hook's read or a refresh. With a `client` prop it is always 30 seconds. `refresh()` still asks the API at once. (ZEN-2339)
- `identify()` and `clearIdentity()` respect the same wait. The context still changes at once. During the wait they make no request and reject with the error of the failed load, without calling `onError` again, and the refresh at the end of the wait still happens. To ask the API at once, pass `{ refresh: true }`, or `true` with `useIdentify()`. Before, that was the same as passing nothing. (ZEN-2339)
- Refreshes that come together now share a load. A foreground or interval refresh that comes while a refresh is running doesn't start another one after it, unless the running one fails: then one follows after the wait. `identify()` and `clearIdentity()` calls that come during a load share one refresh, which starts when that load ends, and reject if the load failed. (ZEN-2339)
- A new context no longer restarts the `backgroundRefreshIntervalMs` interval. (ZEN-2339)
- This package now requires `@zenmanage/sdk` 5.4.0: the peer dependency range is `^5.4.0` where it was `^5.3.0`. That version keeps the rules it has when a refresh fails, and runs one load at a time. Upgrade `@zenmanage/sdk` together with this package. (ZEN-2339)

### Fixed

- With `preload={false}`, a new context no longer clears `error` while the last load is still a failed one. (ZEN-2339)
- A new context no longer sets `isReady` to `false`, or clears `error`, after a refresh that failed. The SDK still serves the rules it had, so the provider stays ready. If no load has worked yet, `isReady` is still `false`. (ZEN-2339)
- `onError` is now called once when several `refresh()` calls, or `identify()` and `clearIdentity()` calls with `{ refresh: true }`, share a load that fails. Before, each call reported it. (ZEN-2339)
- A device clock that is set back no longer stops foreground refreshes until it catches up. (ZEN-2339)

## 2.6.1

### Changed

- Development dependency updates: `react-native` 0.89.0 to 0.89.1, `jsdom` 31.0.1 to 31.3.0, `@types/react` 19.3.3 to 19.3.4, `vite` 8.4.3 to 8.4.5 and `eslint` 10.16.0 to 10.17.0, and the `changesets/action` action 2.1.2 to 2.2.0 that publishing uses. They don't change the package's dependencies, its `react-native` peer range (`>=0.72.0`) or its built files.

## 2.6.0

### Changed

- Rules that list hashed identifiers now match. The API can send the identifiers that context and segment rules target as SHA-256 digests with a salt, so a mobile or client key can't be used to read a list of your users' emails or IDs. Pass the identifier as it is and don't hash it yourself: `@zenmanage/sdk` hashes the context's identifier the same way before it compares, in plain JavaScript, so it works on Hermes on iOS and Android without a native module. The provider, the hooks, `FlagGate` and `withFlag` need no change, and neither does an `AsyncStorageCache`. The hashing is in `@zenmanage/sdk` 5.3.0, so this package now requires it: the `@zenmanage/sdk` peer dependency range is `^5.3.0` where it was `^4.0.0 || ^5.0.0`. Upgrade `@zenmanage/sdk` together with this package. Hashing hides the list, not the people on it: the salt travels with the rules, so anyone who already has an email or ID can check it against the file.
- Development dependency updates: `react-native` 0.88.1 to 0.89.0, `@typescript-eslint/parser` and `@typescript-eslint/eslint-plugin` 8.74.0 to 8.76.0, `eslint-config-prettier` 10.1.9 to 10.2.0 and `vite` 8.4.1 to 8.4.3. They don't change the package's dependencies, its `react-native` peer range (`>=0.72.0`) or its built files.

### Fixed

- `AsyncStorageCache.clear()` now also removes the rules `@zenmanage/sdk` 5.3.0 and later save under `zenmanage_rules_v2`. It removed only `zenmanage_rules`, so after the upgrade it left the saved rules in storage. Rules saved by an earlier version stay under the old key, are not read any more, and are removed by `clear()` too.

## 2.5.0

### Changed

- Maintenance release with no SDK behavior changes. The package is now type-checked with TypeScript 7.0.2, and the tools that still need the older compiler API use TypeScript 6.0.2 instead of 5.9.3. Both are development dependencies. The package's dependencies, peer dependencies and Node.js requirement don't change, and neither do the files it ships.

## 2.4.0

### Changed

- Maintenance release with no SDK behavior changes. Development dependency updates: `jsdom` 24.1.3 to 31.0.1, `vite` 6.4.6 to 8.4.1 and `@types/node` 22.20.7 to 26.6.11, and the `actions/setup-node` action 7.1.0 to 7.2.0 that CI and publishing use. The package's dependencies, peer dependencies and Node.js requirement don't change, and neither do the files it ships.

## 2.3.0

### Changed

- A rules load that fails now shows as an error. When the API is unreachable or answers with an error, the hooks, `FlagGate` and `withFlag` still return your defaults and nothing throws while rendering, but now `error` is set on the provider and on every hook, `isReady` is `false` and `onError` is called once for that failure. A later successful load or refresh clears `error`, and makes the provider ready again if its preload had failed. This covers the preload, the first read with `preload={false}`, a reload once `cacheTtl` has passed, and refreshes (manual, foreground and interval). Only a failed preload sets `isReady` to `false`; a later failure leaves it as it was. Before, a failed load looked like an environment with no flags: `error` was `null`, `onError` wasn't called and `isReady` was `true`.

  This needs `@zenmanage/sdk` 5.2.0 or later, which adds `FlagManager.getLoadError()`. With an older SDK nothing changes. If your app treats `error` as a reason to show an error screen, check it before upgrading: it is now set when the rules can't be loaded.

### Fixed

- `createReactNativeClient` and `FlagsProvider` now refuse a key the SDK can't use with `ConfigurationError` from `@zenmanage/sdk`, as the JavaScript SDK does. Before, they threw a plain `Error`, so `catch (error) { if (error instanceof ConfigurationError) ... }` missed it. This covers a server key (`srv_...`), a key with an unknown prefix, and a `FlagsProvider` given neither a `client` nor an `environmentToken`. The key is still refused before any request, and the messages are unchanged. `ConfigurationError` extends `Error`, so existing `catch` blocks keep working.
- Coming to the foreground now refreshes the rules without an `appState` prop, as `refreshOnForeground` (on by default) says. The provider looked for React Native's `AppState` through `new Function`, which can't see Metro's module-scoped `require`, so in a real app it found nothing and never listened. Only an app that passed its own `appState` was refreshed. The provider now loads `AppState` from `react-native`, the peer dependency, with a dynamic `import()` that Metro resolves. A package that can't load `react-native` (Node, SSR, some unit-test setups) still imports fine and just has no foreground refresh. If you passed `appState` as a workaround, it still wins. If you never did, the app now refetches the rules each time it comes to the foreground, at most once per `minForegroundRefreshIntervalMs` (30 seconds by default), so expect that extra request.

## 2.2.0

### Changed

- The provider's `defaults` collection now applies to `useVariant`, `useBooleanFlag`, `FlagGate` and `withFlag` when you don't give them a default of their own. Before, their built-in `'control'` and `false` always won, so the collection never reached them.

  If you pass `defaults` to `FlagsProvider`, check its entries before upgrading: for a flag that doesn't exist or can't be loaded, `useVariant(key)` now gives the entry instead of `'control'`, and a `true` entry now turns `useBooleanFlag`, `FlagGate` and `withFlag` on (or off with `invert`).

  `useFlag` is unchanged: the default you pass to it wins over the collection, as in `@zenmanage/sdk`. The README now says so.

## 2.1.0

### Changed

- Maintenance release with no SDK behavior changes. Development dependency updates: ESLint 8.57.1 to 10.16.0 (the lint rules now live in the flat `eslint.config.js`) and `eslint-plugin-react-hooks` 5.2.0 to 7.1.1, plus the new development dependencies `@eslint/js` 10.0.1 and `globals` 17.15.0. This clears a medium `glob` advisory in the development tree.

## 2.0.0

### Changed

- **Breaking:** requires `@zenmanage/sdk` 4 or 5. Upgrade it together with this package.
- **Breaking:** requires Node.js 22 or later (`engines.node`). Node.js 18 and 20 have reached end of life.
- Development dependency updates, which clear the open security alerts: Vitest 5, tsup 9, React Native 0.88 and React 19.3. The `react` and `react-native` peer dependency ranges are unchanged.
- **Breaking:** the hooks no longer convert a flag value to another type. The type of the default value picks what is read:

  | Default value | Flag it is read from    | Before                  | Now     |
  | ------------- | ----------------------- | ----------------------- | ------- |
  | boolean       | string or number        | `false` for `""` or `0` | `false` |
  | boolean       | any other non-boolean   | `true`                  | `false` |
  | string        | boolean, number or JSON | the value as text       | `""`    |
  | number        | boolean                 | `1` or `0`              | `0`     |
  | number        | string holding a number | the parsed number       | `0`     |

  This applies to `useFlag`, `useBooleanFlag`, `useVariant`, `FlagGate` and `withFlag`. A boolean default is `true` only for a boolean flag set to `true`. A flag of another type reads as `false`, even when the default is `true`. A missing flag still returns your default. Object defaults behave as before. An array default now always gives an array: a flag that holds no array reads as `[]`, where it used to give `{}` or the flag's JSON object.

  **Check this before upgrading.** `useBooleanFlag`, `FlagGate` and `withFlag` now treat a non-boolean flag as off, so `invert` renders for it. `useVariant` on a boolean flag returns `""`, not `"true"`. Read each flag with a default of the same type as the flag. If you call accessors on the returned `flag` yourself, they follow `@zenmanage/sdk` 4 and 5: `asBool()` is `true` for every string, number and JSON flag, including a number flag holding `0`, so use `flag.isEnabled()` for booleans.

## [1.1.0] - 2026-11-21

### Changed

- Maintenance release with no SDK behavior changes. Development dependency updates: `@typescript-eslint/eslint-plugin` and `parser` 6 to 8, `eslint-config-prettier` 9 to 10, `prettier`, `@testing-library/react` and `@zenmanage/sdk` (used for tests), plus patch updates to the transitive `fast-xml-parser` and `node-forge`.

## [1.0.1] - 2026-10-30

### Changed

- Maintenance release with no SDK behavior changes. The npm README now uses the same badges as the other Zenmanage SDKs.

## [1.0.0] - 2026-10-30

First public release of `@zenmanage/react-native`.

### Added

- `FlagsProvider` with preload, foreground and interval refresh, `onError`, and an optional `client` or `environmentToken`
- `useFlag`, `useVariant`, and `useBooleanFlag`, with JSON flag support (objects and arrays) and literal defaults widened to their primitive type, matching `@zenmanage/react`
- `FlagGate`, `withFlag`, and `useFlagsContext`
- `identify` and `clearIdentity` flows through `useIdentify`, for account-aware targeting
- `revision` on the provider context, which increments after each successful rules refresh
- `AsyncStorageCache` for persistent local caching
- Requests identify as `zenmanage-react-native/<version>` in `X-ZEN-CLIENT-AGENT`
- Expo and bare React Native examples, plus publishing documentation

### Fixed

- Background, foreground, and interval refreshes no longer set `isLoading`, so gated UI stays mounted instead of showing the loading fallback
- Mounted hooks re-evaluate after a refresh, so background refreshes update flag values
- Hooks ignore results from a previous key or context until the new one resolves
- Inline `onError` and `context` props no longer restart preload on every render
