# Zenmanage React Native SDK

[![CI](https://github.com/zenmanage/zenmanage-react-native/actions/workflows/ci.yml/badge.svg)](https://github.com/zenmanage/zenmanage-react-native/actions/workflows/ci.yml) [![Version](https://img.shields.io/npm/v/@zenmanage/react-native)](https://www.npmjs.com/package/@zenmanage/react-native) [![License](https://img.shields.io/github/license/zenmanage/zenmanage-react-native)](LICENSE) [![Codacy Badge](https://app.codacy.com/project/badge/Grade/692b1283bf6f4e72afccdf5c805bbd69)](https://app.codacy.com/gh/zenmanage/zenmanage-react-native/dashboard?utm_source=gh&utm_medium=referral&utm_content=&utm_campaign=Badge_grade) [![TypeScript](https://img.shields.io/badge/TypeScript-Ready-blue.svg)](https://www.typescriptlang.org/)

React Native hooks and provider components for Zenmanage feature flags.

This package extends the same core runtime used by `@zenmanage/sdk` and mirrors the API ergonomics of `@zenmanage/react`, with mobile-focused additions:

- `FlagsProvider` with identify/update flows
- `useFlag`, `useBooleanFlag`, `useVariant`, `useIdentify`
- `AsyncStorageCache` for persistent local caching
- foreground and interval refresh controls for mobile app lifecycles

## Why This Package

- Built for React Native and Expo apps
- Supports mobile keys (`mob_...`) and client keys (`cli_...`)
- Works with custom cache backends or included `AsyncStorageCache`
- Explicit loading/error state for resilient UX
- High coverage and CI-enforced quality thresholds

## Installation

```bash
npm install @zenmanage/react-native @zenmanage/sdk react react-native
```

This package requires `@zenmanage/sdk` 5.4.0 or later and Node.js 22 or later.

Optional persistent cache dependency (recommended):

```bash
npm install @react-native-async-storage/async-storage
```

## Key Compatibility

- React Native/Expo runtime: use mobile keys prefixed with `mob_`
- Client/browser-compatible flow: client keys prefixed with `cli_`
- Server keys (`srv_`) are rejected by this package, as is any key with another prefix. `createReactNativeClient` and `FlagsProvider` throw a `ConfigurationError` (from `@zenmanage/sdk`) before any request is made

## Quick Start

```tsx
import React, { type JSX } from 'react';
import { Text, View } from 'react-native';
import { FlagsProvider, useFlag } from '@zenmanage/react-native';

function CheckoutLabel(): JSX.Element {
  const { value: enabled, isLoading } = useFlag('new-checkout', false);

  if (isLoading) {
    return <Text>Loading flags...</Text>;
  }

  return <Text>{enabled ? 'Checkout (New)' : 'Checkout'}</Text>;
}

export function App(): JSX.Element {
  return (
    <FlagsProvider environmentToken="mob_your_mobile_key_here">
      <View style={{ padding: 24 }}>
        <CheckoutLabel />
      </View>
    </FlagsProvider>
  );
}
```

## API

### `FlagsProvider`

Initializes SDK state, exposes manager/context, and supports mobile refresh behavior.

```tsx
<FlagsProvider
  environmentToken="mob_your_mobile_key_here"
  cacheTtl={3600}
  enableUsageReporting={true}
  preload={true}
  refreshOnForeground={true}
  minForegroundRefreshIntervalMs={30000}
  backgroundRefreshIntervalMs={120000}
  onError={(error) => console.error(error)}
>
  <App />
</FlagsProvider>
```

Props:

- `client?`: existing `Zenmanage` client instance
- `environmentToken?`: token used to create internal client
- `apiEndpoint?`: custom API base URL
- `cacheTtl?`: cache TTL in seconds
- `enableUsageReporting?`: usage reporting toggle
- `context?`: base `Context` used for evaluation
- `defaults?`: `DefaultsCollection` fallback values, used by reads that don't name a default of their own. See [Provider Defaults](#provider-defaults)
- `cache?`: custom cache implementation (`Cache`)
- `preload?`: preload all flags on mount (default: `true`)
- `refreshOnForeground?`: refresh when app returns to foreground (default: `true`). After a failed load it waits first; see [Refreshes after a failed load](#refreshes-after-a-failed-load)
- `minForegroundRefreshIntervalMs?`: debounce for foreground refreshes (default: `30000`)
- `backgroundRefreshIntervalMs?`: periodic refresh interval in ms (optional). It waits after a failed load too
- `appState?`: custom `AppState` adapter (for testing/advanced control)
- `onError?`: preload/refresh error callback. It is called once for each failure. This includes a rules load that failed and fell back to your defaults, whether it was the preload, a read or a refresh; see [Failed loads](#failed-loads)

### `useFlag(key, defaultValue)`

```tsx
const { value, flag, isLoading, error, refresh } = useFlag('checkout-v2', false);
```

### Failed loads

When the rules can't be loaded (the API is unreachable or answers with an error), the hooks, `FlagGate` and `withFlag` keep working: they return the default you gave them, or the [provider's `defaults`](#provider-defaults) entry, and nothing throws while rendering. Loading ends, and the failure shows in three places:

- `error` on `useFlagsContext()` and on every hook is set.
- `onError` is called once for that failure. Re-rendering, loading again or reading again doesn't call it again for the same failure; a new failure calls it again, and refreshes that shared a load report it once. Every refresh that asks the API and fails is reported.
- A later successful load or refresh clears `error`, and makes the provider ready again if its preload had failed.

Only a failed first load, by the preload, leaves `isReady` at `false`. After a load has worked, the provider stays ready when a later one fails, also when you change the context during an outage. A load that fails later (the first read with `preload={false}`, a reload once `cacheTtl` has passed, or a refresh) sets `error` and calls `onError`, and leaves `isReady` as it was: the hooks already show your defaults, or the old rules the SDK keeps serving.

### Refreshes after a failed load

After a failed load (the preload, a read or a refresh), the provider waits 30 seconds before it asks the API again, or `cacheTtl` if that is shorter. With a `client` prop the wait is always 30 seconds, because the provider can't see that client's `cacheTtl`. What happens during the wait depends on who asks:

| During the wait                                         | What happens                                                                            |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| the app comes to the foreground, or the interval passes | no request now, and one refresh when the wait is over                                   |
| `identify(context)`, `clearIdentity()`                  | the context changes, the call rejects with the last error, and the same refresh follows |
| `identify(context, { refresh: false })`                 | the context changes, with no refresh                                                    |
| `refresh()`, `identify(context, { refresh: true })`     | asks the API at once                                                                    |

However many of them come during the wait, there is one refresh at the end of it. If a load works before that, it isn't needed and doesn't run. `minForegroundRefreshIntervalMs` doesn't hold it back.

### `useVariant(key, defaultVariant?)`

Without a `defaultVariant`, the default is the [provider's `defaults`](#provider-defaults) entry for the key, or `'control'` if there is none.

```tsx
const { variant } = useVariant('checkout-flow', 'control');
```

### `useBooleanFlag(key, defaultValue?)`

Without a `defaultValue`, the default is the [provider's `defaults`](#provider-defaults) entry for the key, or `false` if there is none.

```tsx
const { value } = useBooleanFlag('mobile-payments', false);
```

### Flag types

The type of the default value picks how a flag is read. Values are never converted from one type to another, so give each flag a default of the same type as the flag:

| Default value | Reads          | Flag of another type |
| ------------- | -------------- | -------------------- |
| boolean       | a boolean flag | `false`              |
| string        | a string flag  | `""`                 |
| number        | a number flag  | `0`                  |
| object        | a JSON flag    | `{}`                 |
| array         | a JSON array   | `[]`                 |

An array default always gives an array, so a JSON flag that holds an object reads as `[]` too.

A missing flag returns your default. A flag that exists with a different type does not: for example, `useBooleanFlag('retry-limit', true)` is `false` when `retry-limit` is a number flag, and `useVariant` on a boolean flag returns `""`. `FlagGate` and `withFlag` read boolean flags, so any other flag type counts as off (and renders when `invert` is set).

The `flag` a hook returns is the SDK's own object. Its `asBool()` is `true` for every string, number and JSON flag, whatever its value, so use `flag.isEnabled()` to ask whether a boolean flag is on.

### JSON flags

Pass an object or array as the default to read a JSON flag. Type it with a generic when the default doesn't say enough:

```tsx
const { value } = useFlag('onboarding-config', { steps: 3, skippable: false });
const { value: ranks } = useFlag<number[]>('ranking-weights', []);
```

### `withFlag(key, options)`

Wraps a component so it renders only when the flag is on (or off, with `invert`). Without a `defaultValue` option, the default is the [provider's `defaults`](#provider-defaults) entry for the key, or `false` if there is none.

```tsx
const BetaCheckout = withFlag('beta-checkout', {
  invert: false,
  loadingFallback: <Spinner />,
  disabledFallback: <LegacyCheckout />,
})(NewCheckout);
```

### `FlagGate`

Declarative conditional rendering. It takes its default the same way `withFlag` does, from the `defaultValue` prop or the provider's `defaults`:

```tsx
<FlagGate flagKey="beta-chat" loadingFallback={<Spinner />} disabledFallback={<LegacyChat />}>
  <BetaChat />
</FlagGate>
```

Background and foreground refreshes never show `loadingFallback`. Gated UI stays mounted while rules re-fetch, and its value updates once the new rules land.

### Provider Defaults

A default covers a flag that doesn't exist, or can't be loaded. You can name one on each read, or collect them on the provider:

```tsx
import { DefaultsCollection } from '@zenmanage/sdk';

const defaults = DefaultsCollection.fromObject({
  'checkout-flow': 'one-page',
  'beta-chat': true,
});

<FlagsProvider environmentToken="mob_your_mobile_key_here" defaults={defaults}>
  <App />
</FlagsProvider>;
```

A default named on the read wins over the collection, as it does in `@zenmanage/sdk`:

| Read                                     | Default for a missing flag               |
| ---------------------------------------- | ---------------------------------------- |
| `useFlag(key, defaultValue)`             | `defaultValue`, always                   |
| `useVariant(key)`                        | the collection's entry, else `'control'` |
| `useVariant(key, 'a')`                   | `'a'`                                    |
| `useBooleanFlag(key)`                    | the collection's entry, else `false`     |
| `FlagGate`, `withFlag` without a default | the collection's entry, else `false`     |
| any of these with a default              | the default you gave                     |
| `useFlagsContext().manager.single(key)`  | the collection's entry, else it throws   |

An entry is read like a flag of its own type: for `useVariant`, an entry that isn't a string reads as `""`, and only a boolean `true` entry turns `useBooleanFlag`, `FlagGate` or `withFlag` on. The entries keep applying after `identify` and `clearIdentity`.

### `useFlagsContext()`

Returns the provider's state: `manager`, `client`, `isReady`, `isLoading`, `error`, `revision`, and `refresh()`. `revision` increments after each successful rules refresh.

### `useIdentify()`

Identity-focused helper for login/logout or account switching.

```tsx
import { Context } from '@zenmanage/sdk';

const { identify, clearIdentity, currentContext } = useIdentify();

await identify(Context.single('user', 'user-123')); // refreshes by default
await clearIdentity(); // clears context and refreshes by default
```

Both reject when the refresh fails, so handle the error if you wait for them. The context has changed either way. Shortly after a failed load they reject without asking the API; pass `true` as the last argument (`identify(context, true)`, `clearIdentity(true)`) to ask at once, or `false` to skip the refresh. On `useFlagsContext()` the same choice is an option: `identify(context, { refresh: true })`. See [Refreshes after a failed load](#refreshes-after-a-failed-load).

### `createReactNativeClient(options)`

Programmatic client creation for advanced setups.

```tsx
import { createReactNativeClient } from '@zenmanage/react-native';

const client = createReactNativeClient({
  environmentToken: 'mob_your_mobile_key_here',
  cacheTtl: 600,
});
```

### `AsyncStorageCache`

Persistent cache adapter for React Native.

```tsx
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AsyncStorageCache } from '@zenmanage/react-native';

const cache = new AsyncStorageCache({
  storage: AsyncStorage,
  keyPrefix: 'zenmanage',
});
```

Use it with `FlagsProvider`:

```tsx
<FlagsProvider environmentToken="mob_key" cache={cache}>
  <App />
</FlagsProvider>
```

## Hashed identifiers

The API can list the identifiers that rules and segments target as hashes, so a mobile or client key can't be used to read a list of your users' emails or IDs. Pass the identifier as it is, and don't hash it yourself: `@zenmanage/sdk` hashes the context's identifier the same way before it compares, so the rules match as they do without hashing. It does this in plain JavaScript, so it needs no native module and works on Hermes on iOS and Android. The provider, the hooks, `FlagGate`, `withFlag` and `AsyncStorageCache` need no change, and the saved rules keep their hashes.

Hashing hides the list, not the people on it: the salt travels with the rules, so someone who already has an email or ID can check it against the file, and guessable identifiers (emails, sequential IDs) can be tested offline. Random IDs hold up; don't treat hashed identifiers as confidential.

## Usage Patterns

### Context-Based Targeting

```tsx
import type { JSX } from 'react';
import { Attribute, Context } from '@zenmanage/sdk';
import { FlagsProvider, useFlag } from '@zenmanage/react-native';

const userContext = new Context('user', 'Jane', 'user-123', [
  new Attribute('country', ['US']),
  new Attribute('plan', ['pro']),
]);

function PremiumBanner(): JSX.Element | null {
  const { value } = useFlag('premium-banner', false);
  return value ? <Text>Premium Banner</Text> : null;
}

export function App(): JSX.Element {
  return (
    <FlagsProvider environmentToken="mob_key" context={userContext}>
      <PremiumBanner />
    </FlagsProvider>
  );
}
```

### Login / Account-Switch Identity Flow

```tsx
import { Context } from '@zenmanage/sdk';
import { useIdentify } from '@zenmanage/react-native';

const { identify, clearIdentity } = useIdentify();

await identify(Context.single('user', 'user-42')); // after login
await clearIdentity(); // after logout
```

## Examples

See [examples/README.md](examples/README.md) for a full set of examples matching core SDK use-cases:

- `simple-flags.tsx`
- `context-based-flags.tsx`
- `ab-testing.tsx`
- `defaults.tsx`
- `caching.tsx`
- `percentage-rollouts.tsx`
- Expo app sample: `examples/expo-app/App.tsx`
- Bare React Native sample: `examples/bare-react-native/App.tsx`

## Development

```bash
npm install
npm run validate
```

Useful commands:

- `npm run lint`
- `npm run type-check`
- `npm run test:coverage`
- `npm run build`

## Publishing

Use [docs/PUBLISHING_NEXT_STEPS.md](docs/PUBLISHING_NEXT_STEPS.md).

Automated releases are configured with Changesets via:

- `.changeset/config.json`
- `.github/workflows/release.yml`

## License

MIT
