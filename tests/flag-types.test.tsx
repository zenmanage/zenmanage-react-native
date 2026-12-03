import { render, renderHook, screen, waitFor } from '@testing-library/react';
import type { FlagData, FlagType, FlagValue } from '@zenmanage/sdk';
import type { PropsWithChildren, ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FlagGate } from '../src/FlagGate';
import { FlagsProvider } from '../src/FlagsProvider';
import { useBooleanFlag, useFlag, useVariant } from '../src/hooks';
import { withFlag } from '../src/withFlag';

// These run through a real client and rules payload, with only the network stubbed, so they cover
// what the installed @zenmanage/sdk actually does with a flag read as the wrong type.

function flag(key: string, type: FlagType, value: FlagValue): FlagData {
  return {
    version: '1',
    type,
    key,
    name: key,
    target: { value: { value: { [type]: value } } },
    rules: [],
  };
}

const RULES = {
  version: '1',
  flags: [
    flag('bool-on', 'boolean', true),
    flag('bool-off', 'boolean', false),
    flag('string-text', 'string', 'one-page'),
    flag('string-empty', 'string', ''),
    flag('string-numeric', 'string', '42'),
    flag('number-set', 'number', 1500),
    flag('number-zero', 'number', 0),
    flag('json-object', 'json', { theme: 'dark' }),
    flag('json-array', 'json', [1, 2]),
  ],
};

const NON_BOOLEAN_KEYS = [
  'string-text',
  'string-empty',
  'string-numeric',
  'number-set',
  'number-zero',
  'json-object',
];

function Wrapper({ children }: PropsWithChildren): JSX.Element {
  return (
    <FlagsProvider environmentToken="mob_test_mobile_key" enableUsageReporting={false}>
      {children}
    </FlagsProvider>
  );
}

async function read<T extends FlagValue>(key: string, defaultValue: T): Promise<unknown> {
  const { result } = renderHook(() => useFlag(key, defaultValue), { wrapper: Wrapper });
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(result.current.error).toBeNull();

  return result.current.value;
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const body = input.startsWith('https://cdn.test')
        ? RULES
        : { data: { cdn: 'https://cdn.test', path: '/rules.json' } };

      return { ok: true, status: 200, json: async () => body };
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('boolean reads', () => {
  it('returns the value of a boolean flag', async () => {
    expect(await read('bool-on', false)).toBe(true);
    expect(await read('bool-off', true)).toBe(false);
  });

  it.each(NON_BOOLEAN_KEYS)('reads %s as false, even with a true default', async (key) => {
    expect(await read(key, false)).toBe(false);
    expect(await read(key, true)).toBe(false);
  });

  it('returns the default for a missing flag', async () => {
    expect(await read('missing', true)).toBe(true);
    expect(await read('missing', false)).toBe(false);
  });

  it('useBooleanFlag reads a non-boolean flag as off', async () => {
    const { result } = renderHook(() => useBooleanFlag('number-zero', true), { wrapper: Wrapper });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.value).toBe(false);
  });
});

describe('string and number reads', () => {
  it('returns the value of a flag with the matching type', async () => {
    expect(await read('string-text', 'unset')).toBe('one-page');
    expect(await read('number-set', 7)).toBe(1500);
  });

  it.each(['bool-on', 'number-set', 'json-object'])('reads %s as an empty string', async (key) => {
    expect(await read(key, 'unset')).toBe('');
  });

  it.each(['bool-on', 'string-numeric', 'json-object'])('reads %s as zero', async (key) => {
    expect(await read(key, 7)).toBe(0);
  });

  it('returns the default for a missing flag', async () => {
    expect(await read('missing', 'unset')).toBe('unset');
    expect(await read('missing', 7)).toBe(7);
  });

  it('useVariant on a boolean flag returns an empty string, not "true"', async () => {
    const { result } = renderHook(() => useVariant('bool-on'), { wrapper: Wrapper });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.variant).toBe('');
  });
});

describe('json reads', () => {
  it('returns the value of a json flag', async () => {
    expect(await read('json-object', { theme: 'light' })).toEqual({ theme: 'dark' });
  });

  it.each(['bool-on', 'string-text', 'number-set'])('reads %s as an empty object', async (key) => {
    expect(await read(key, { theme: 'light' })).toEqual({});
  });

  it('returns the default for a missing flag', async () => {
    expect(await read('missing', { theme: 'light' })).toEqual({ theme: 'light' });
  });

  it('returns the array of a json flag that holds one', async () => {
    expect(await read<number[]>('json-array', [9])).toEqual([1, 2]);
  });

  it.each(['bool-on', 'string-text', 'number-set', 'json-object'])(
    'reads %s as an empty array through an array default',
    async (key) => {
      expect(await read<number[]>(key, [9])).toEqual([]);
    }
  );

  it('returns the array default for a missing flag', async () => {
    expect(await read<number[]>('missing', [9])).toEqual([9]);
  });
});

/** Renders a gate whose two sides read "on" and "off", and checks which one shows. */
async function expectSide(gate: ReactElement, side: 'on' | 'off'): Promise<void> {
  render(<Wrapper>{gate}</Wrapper>);

  await waitFor(() => expect(screen.getByText(side)).toBeTruthy());
  expect(screen.queryByText(side === 'on' ? 'off' : 'on')).toBeNull();
}

describe('gating on a non-boolean flag', () => {
  it('FlagGate shows the disabled fallback, even with a true default', async () => {
    await expectSide(
      <FlagGate flagKey="number-zero" defaultValue disabledFallback={<span>off</span>}>
        <span>on</span>
      </FlagGate>,
      'off'
    );
  });

  it('FlagGate with invert renders its children', async () => {
    await expectSide(
      <FlagGate flagKey="string-text" invert disabledFallback={<span>off</span>}>
        <span>on</span>
      </FlagGate>,
      'on'
    );
  });

  it('withFlag shows the disabled fallback, even with a true default', async () => {
    const Wrapped = withFlag('number-zero', {
      defaultValue: true,
      disabledFallback: <span>off</span>,
    })(() => <span>on</span>);

    await expectSide(<Wrapped />, 'off');
  });

  it('withFlag with invert renders the wrapped component', async () => {
    const Wrapped = withFlag('string-text', {
      invert: true,
      disabledFallback: <span>off</span>,
    })(() => <span>on</span>);

    await expectSide(<Wrapped />, 'on');
  });
});
