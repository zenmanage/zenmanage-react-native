import type { PropsWithChildren } from 'react';
import React from 'react';
import { Flag, type FlagType } from '@zenmanage/sdk';
import { FlagsProvider } from '../src/FlagsProvider';

type FlagPrimitive = boolean | string | number;

export interface MockManager {
  withContext: ReturnType<typeof vi.fn>;
  withDefaults: ReturnType<typeof vi.fn>;
  single: ReturnType<typeof vi.fn>;
  all: ReturnType<typeof vi.fn>;
  refreshRules: ReturnType<typeof vi.fn>;
  /** The SDK's own manager always has it. A mock without it never reports a load error. */
  getLoadError?: ReturnType<typeof vi.fn>;
}

export interface MockClient {
  flags: ReturnType<typeof vi.fn>;
}

/** A real SDK flag, so the accessors behave exactly as they do in an app. */
export function createMockFlag(value: FlagPrimitive, key = 'mock-flag'): Flag {
  const type = typeof value as FlagType;

  return new Flag('1', type, key, key, { value: { value: { [type]: value } } }, []);
}

export function createMockManager(seed: Record<string, FlagPrimitive> = {}): MockManager {
  const single = vi.fn(async (key: string, defaultValue?: FlagPrimitive) => {
    if (Object.prototype.hasOwnProperty.call(seed, key)) {
      return createMockFlag(seed[key]);
    }

    if (defaultValue !== undefined) {
      return createMockFlag(defaultValue);
    }

    throw new Error(`Flag not found: ${key}`);
  });

  const manager: MockManager = {
    withContext: vi.fn(),
    withDefaults: vi.fn(),
    single,
    all: vi.fn(async () => Object.keys(seed).map((key) => createMockFlag(seed[key]))),
    refreshRules: vi.fn(async () => undefined),
  };

  manager.withContext.mockReturnValue(manager);
  manager.withDefaults.mockReturnValue(manager);

  return manager;
}

export function createMockClient(manager: MockManager): MockClient {
  return {
    flags: vi.fn(() => manager),
  };
}

export function createWrapper(client: MockClient, preload = false): React.FC<PropsWithChildren> {
  return function Wrapper({ children }: PropsWithChildren) {
    return (
      <FlagsProvider client={client as never} preload={preload}>
        {children}
      </FlagsProvider>
    );
  };
}
