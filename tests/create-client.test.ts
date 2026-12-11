import { describe, expect, it } from 'vitest';
import { ConfigurationError } from '@zenmanage/sdk';
import type { Logger } from '@zenmanage/sdk';
import { version as PACKAGE_VERSION } from '../package.json';
import {
  buildReactNativeConfig,
  createReactNativeClient,
  isReactNativeLikeRuntime,
} from '../src/createClient';

describe('buildReactNativeConfig', () => {
  it('identifies the package as zenmanage-react-native instead of the inherited JS default', () => {
    const config = buildReactNativeConfig({ environmentToken: 'mob_example' });

    expect(config.clientAgent).toBe('zenmanage-react-native');
  });

  it('reports the package.json version as the SDK version', () => {
    const config = buildReactNativeConfig({ environmentToken: 'mob_example' });

    expect(config.sdkVersion).toBe(PACKAGE_VERSION);
  });
});

describe('createReactNativeClient', () => {
  it('accepts mobile token', () => {
    const client = createReactNativeClient({ environmentToken: 'mob_example' });
    expect(client.flags).toBeDefined();
  });

  it('accepts client token', () => {
    const client = createReactNativeClient({ environmentToken: 'cli_example' });
    expect(client.flags).toBeDefined();
  });

  it('rejects a server token with a ConfigurationError', () => {
    const create = () => createReactNativeClient({ environmentToken: 'srv_example' });

    expect(create).toThrow(ConfigurationError);
    expect(create).toThrow(
      'Invalid environment token for React Native runtime: server key provided. Use cli_... or mob_...'
    );
  });

  it('rejects a token with an unknown prefix with a ConfigurationError', () => {
    const create = () => createReactNativeClient({ environmentToken: 'abc_example' });

    expect(create).toThrow(ConfigurationError);
    expect(create).toThrow('Invalid environment token format. Expected cli_... or mob_...');
  });

  it('rejects an empty token with a ConfigurationError', () => {
    expect(() => createReactNativeClient({ environmentToken: '' })).toThrow(ConfigurationError);
  });

  it('refuses a bad token before it builds a config', () => {
    expect(() => buildReactNativeConfig({ environmentToken: 'srv_example' })).toThrow(
      ConfigurationError
    );
  });

  it('detects runtime using navigator', () => {
    expect(typeof isReactNativeLikeRuntime()).toBe('boolean');
  });

  it('returns true when navigator indicates ReactNative', () => {
    const previousNavigator = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', {
      value: { product: 'ReactNative' },
      configurable: true,
    });

    expect(isReactNativeLikeRuntime()).toBe(true);

    Object.defineProperty(globalThis, 'navigator', {
      value: previousNavigator,
      configurable: true,
    });
  });

  it('accepts explicit logger and cache options', () => {
    const logger: Logger = {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    };
    const cache = {
      get: async () => null,
      set: async () => undefined,
      has: async () => false,
      delete: async () => undefined,
      clear: async () => undefined,
    };

    const client = createReactNativeClient({
      environmentToken: 'mob_with_options',
      logger,
      cache,
      apiEndpoint: 'https://api.zenmanage.com',
      cacheTtl: 120,
      enableUsageReporting: false,
    });

    expect(client.flags).toBeDefined();
  });
});
