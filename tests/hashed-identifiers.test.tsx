import { act, render, waitFor } from '@testing-library/react';
import { Attribute, Context } from '@zenmanage/sdk';
import type { JSX } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AsyncStorageCache } from '../src/cache/AsyncStorageCache';
import { FlagGate } from '../src/FlagGate';
import { FlagsProvider } from '../src/FlagsProvider';
import { useBooleanFlag, useFlag, useIdentify, useVariant } from '../src/hooks';
import type { FlagsProviderProps } from '../src/types';
import { withFlag } from '../src/withFlag';
import {
  ALICE,
  BOB,
  NOTHING_MATCHES,
  OTHER_SALT,
  SALT,
  digest,
  flagPayload,
  identifierFlags,
  marker,
  raw,
  rule,
  rulesFetches,
  rulesFile,
  stubFile,
  stubFiles,
} from './hashed';

// A mobile key in a rules file whose context and segment rules list digests, read by the real
// @zenmanage/sdk through the provider, the hooks and the gate. See ./hashed.ts.

type Props = Partial<FlagsProviderProps>;

const KEYS = Object.keys(ALICE);

afterEach(() => {
  vi.unstubAllGlobals();
});

function Provider({ children, ...props }: Props): JSX.Element {
  return (
    <FlagsProvider environmentToken="mob_example" enableUsageReporting={false} {...props}>
      {children}
    </FlagsProvider>
  );
}

function Row({ flagKey }: { flagKey: string }): JSX.Element {
  const { variant, isLoading } = useVariant(flagKey, 'fallback');

  return (
    <span data-testid={flagKey} data-loading={String(isLoading)}>
      {variant}
    </span>
  );
}

/** Renders a provider that reads every identifier flag, and returns what each one serves. */
async function readAll(props: Props): Promise<Record<string, string>> {
  const { getByTestId } = render(
    <Provider {...props}>
      {KEYS.map((key) => (
        <Row key={key} flagKey={key} />
      ))}
    </Provider>
  );

  await waitFor(() =>
    expect(KEYS.every((key) => getByTestId(key).dataset.loading === 'false')).toBe(true)
  );

  return Object.fromEntries(KEYS.map((key) => [key, getByTestId(key).textContent ?? '']));
}

function memoryStorage() {
  const memory = new Map<string, string>();

  return {
    memory,
    getItem: vi.fn(async (key: string) => memory.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      memory.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      memory.delete(key);
    }),
  };
}

describe('a rules file that lists hashed identifiers, through the provider and the hooks', () => {
  it('matches context and segment rules for the provider context, whatever the comparer', async () => {
    stubFile(identifierFlags(digest), marker());

    expect(await readAll({ context: Context.single('user', 'alice') })).toEqual(ALICE);
  });

  it('serves the other outcome to a context that is not listed', async () => {
    stubFile(identifierFlags(digest), marker());

    expect(await readAll({ context: Context.single('user', 'bob') })).toEqual(BOB);
  });

  it('serves the same values as the same rules listing raw identifiers', async () => {
    stubFile(identifierFlags(raw), undefined);
    const fromRaw = await readAll({ context: Context.single('user', 'alice') });
    document.body.innerHTML = '';

    stubFile(identifierFlags(digest), marker());
    const fromDigests = await readAll({ context: Context.single('user', 'alice') });

    expect(fromDigests).toEqual(fromRaw);
    expect(fromDigests).toEqual(ALICE);
  });

  it('keeps the type filter of a listed entry', async () => {
    stubFile(identifierFlags(digest), marker());

    // `alice` as a team is not the listed `user`, so nothing matches, negated rules included
    const served = await readAll({ context: Context.single('team', 'alice') });

    expect(served['context-equal']).toBe('fallback');
    expect(served['context-in']).toBe('fallback');
    expect(served['segment-in']).toBe('fallback');
  });

  it('hashes the identifier as it was given: case and surrounding spaces count', async () => {
    stubFile(identifierFlags(digest), marker());

    for (const identifier of ['Alice', 'ALICE', ' alice', 'alice ']) {
      const served = await readAll({ context: Context.single('user', identifier) });
      document.body.innerHTML = '';

      expect(served['context-equal']).toBe('fallback');
    }
  });

  it('matches non-ASCII text as given', async () => {
    const identifier = 'jürgen-😀';
    stubFile(
      [
        flagPayload('unicode', 'string', { string: 'fallback' }, [
          rule('context', 'equal', [{ identifier: digest(identifier), type: 'user' }], {
            string: 'match',
          }),
        ]),
      ],
      marker()
    );

    const { getByTestId } = render(
      <Provider context={Context.single('user', identifier)}>
        <Row flagKey="unicode" />
      </Provider>
    );

    await waitFor(() => expect(getByTestId('unicode').textContent).toBe('match'));
  });

  it.each([
    ['no context at all', undefined],
    ['a context with no identifier', new Context('user')],
    ['an empty identifier', Context.single('user', '')],
  ])('matches no context or segment rule for %s, negated ones included', async (_name, context) => {
    stubFile(identifierFlags(digest), marker());

    expect(await readAll({ context })).toEqual(NOTHING_MATCHES);
  });

  it('leaves attribute rules and the flag target working', async () => {
    stubFile(
      [
        flagPayload('plan', 'string', { string: 'fallback' }, [
          {
            version: 'rul_plan',
            description: '',
            position: 1,
            criteria: {
              selector: 'attribute',
              selector_subtype: 'plan',
              comparer: 'equal',
              values: ['pro'],
            },
            value: { version: 'val_rule', value: { string: 'pro-plan' } },
          },
        ]),
        flagPayload('plain', 'boolean', { boolean: true }),
      ],
      marker()
    );
    const context = Context.single('user', 'alice');
    context.addAttribute(new Attribute('plan', ['pro']));

    function Probe(): JSX.Element {
      const plan = useFlag('plan', 'fallback');
      const plain = useBooleanFlag('plain', false);

      return (
        <span data-testid="probe">
          {plan.value}/{String(plain.value)}/{String(plan.isLoading || plain.isLoading)}
        </span>
      );
    }

    const { getByTestId } = render(
      <Provider context={context}>
        <Probe />
      </Provider>
    );

    await waitFor(() => expect(getByTestId('probe').textContent).toBe('pro-plan/true/false'));
  });

  it('serves your default for a rules file with an unknown algorithm or an unusable salt', async () => {
    for (const bad of [
      { algorithm: 'sha1', salt: SALT },
      { algorithm: 'sha256' },
      { algorithm: 'sha256', salt: '' },
      { algorithm: 'sha256', salt: 42 },
    ]) {
      stubFile(identifierFlags(digest), bad);

      const served = await readAll({ context: Context.single('user', 'alice') });
      document.body.innerHTML = '';

      expect(served).toEqual(NOTHING_MATCHES);
    }
  });

  it('works where the runtime has no crypto at all, as on Hermes', async () => {
    // Hermes has neither `crypto.subtle` nor Node's `crypto`: the engine hashes in plain
    // JavaScript, so a mobile app links no native module for it
    vi.stubGlobal('crypto', undefined);
    stubFile(identifierFlags(digest), marker());

    expect(await readAll({ context: Context.single('user', 'alice') })).toEqual(ALICE);
  });
});

describe('a hashed rules file through the gate and the other readers', () => {
  const gateFlags = [
    flagPayload('gated', 'boolean', { boolean: false }, [
      rule('context', 'in', [{ identifier: digest('alice'), type: 'user' }], { boolean: true }),
    ]),
  ];

  function Gated({ invert = false }: { invert?: boolean }): JSX.Element {
    return (
      <FlagGate
        flagKey="gated"
        invert={invert}
        loadingFallback={<span>loading</span>}
        disabledFallback={<span>off</span>}
      >
        <span>on</span>
      </FlagGate>
    );
  }

  it('opens the gate for a listed identifier and keeps it shut for another', async () => {
    stubFile(gateFlags, marker());

    const listed = render(
      <Provider context={Context.single('user', 'alice')}>
        <Gated />
      </Provider>
    );
    await waitFor(() => expect(listed.queryByText('on')).not.toBeNull());
    listed.unmount();

    const other = render(
      <Provider context={Context.single('user', 'bob')}>
        <Gated />
      </Provider>
    );
    await waitFor(() => expect(other.queryByText('off')).not.toBeNull());
    expect(other.queryByText('on')).toBeNull();
  });

  it('inverts the gate the same way', async () => {
    stubFile(gateFlags, marker());

    const { queryByText } = render(
      <Provider context={Context.single('user', 'alice')}>
        <Gated invert />
      </Provider>
    );

    await waitFor(() => expect(queryByText('off')).not.toBeNull());
  });

  it('serves a flag wrapped with withFlag', async () => {
    stubFile(gateFlags, marker());
    const Wrapped = withFlag('gated', {
      defaultValue: false,
      fallback: <span>off</span>,
    })(() => <span>on</span>);

    const { queryByText } = render(
      <Provider context={Context.single('user', 'alice')}>
        <Wrapped />
      </Provider>
    );

    await waitFor(() => expect(queryByText('on')).not.toBeNull());
  });

  it('matches again for the new context after identify, and after clearIdentity', async () => {
    stubFile(identifierFlags(digest), marker());
    let controls: ReturnType<typeof useIdentify> | undefined;

    function Controls(): null {
      controls = useIdentify();
      return null;
    }

    const { getByTestId } = render(
      <Provider context={Context.single('user', 'bob')}>
        <Controls />
        <Row flagKey="context-equal" />
      </Provider>
    );

    await waitFor(() => expect(getByTestId('context-equal').dataset.loading).toBe('false'));
    expect(getByTestId('context-equal').textContent).toBe('fallback');

    await act(async () => {
      await controls?.identify(Context.single('user', 'alice'));
    });
    await waitFor(() => expect(getByTestId('context-equal').textContent).toBe('match'));

    await act(async () => {
      await controls?.clearIdentity();
    });
    await waitFor(() => expect(getByTestId('context-equal').textContent).toBe('fallback'));
  });

  it('follows a refresh to a file hashed under another salt', async () => {
    let salt = SALT;
    let served = 'match-1';
    const fetchMock = stubFiles(() =>
      rulesFile(
        [
          flagPayload('salted', 'string', { string: 'fallback' }, [
            rule('context', 'equal', [{ identifier: digest('alice', salt), type: 'user' }], {
              string: served,
            }),
          ]),
        ],
        marker(salt)
      )
    );
    let refresh: (() => Promise<void>) | undefined;

    function Salted(): JSX.Element {
      const flag = useVariant('salted', 'fallback');
      refresh = flag.refresh;

      return <span data-testid="salted">{flag.isLoading ? 'loading' : flag.variant}</span>;
    }

    const { getByTestId } = render(
      <Provider context={Context.single('user', 'alice')} cacheTtl={1}>
        <Salted />
      </Provider>
    );

    await waitFor(() => expect(getByTestId('salted').textContent).toBe('match-1'));
    expect(rulesFetches(fetchMock)).toBe(1);

    // The API rotates the salt and serves a different value with it: the refresh must load the
    // new file, hashed with the new salt, and match it. The old file would still serve match-1.
    salt = OTHER_SALT;
    served = 'match-2';
    await act(async () => {
      await refresh?.();
    });
    await waitFor(() => expect(getByTestId('salted').textContent).toBe('match-2'));
    expect(rulesFetches(fetchMock)).toBe(2);
  });
});

describe('a hashed rules file read back from the AsyncStorage cache', () => {
  const STORED_KEY = 'zenmanage:zenmanage_rules_v2';

  it('stores the marker and the salt with the rules, under the key the SDK now uses', async () => {
    stubFile(identifierFlags(digest), marker());
    const storage = memoryStorage();

    await readAll({
      context: Context.single('user', 'alice'),
      cache: new AsyncStorageCache({ storage }),
    });

    expect([...storage.memory.keys()]).toEqual([STORED_KEY]);
    const stored = JSON.parse(storage.memory.get(STORED_KEY) ?? '{}') as { value: string };
    const rules = JSON.parse(stored.value) as { identifier_hash?: unknown };

    expect(rules.identifier_hash).toEqual(marker());
  });

  it('matches from the saved rules alone, with no request for the rules file', async () => {
    const storage = memoryStorage();
    const first = stubFile(identifierFlags(digest), marker());
    await readAll({
      context: Context.single('user', 'alice'),
      cache: new AsyncStorageCache({ storage }),
    });
    expect(rulesFetches(first)).toBe(1);
    document.body.innerHTML = '';

    // A new launch of the app: a new client and an empty memory, with the same storage
    const second = stubFile([], undefined);
    const served = await readAll({
      context: Context.single('user', 'alice'),
      cache: new AsyncStorageCache({ storage }),
    });

    expect(served).toEqual(ALICE);
    expect(rulesFetches(second)).toBe(0);
  });

  it('serves the other outcome from the saved rules to a context that is not listed', async () => {
    const storage = memoryStorage();
    stubFile(identifierFlags(digest), marker());
    await readAll({
      context: Context.single('user', 'alice'),
      cache: new AsyncStorageCache({ storage }),
    });
    document.body.innerHTML = '';

    stubFile([], undefined);

    expect(
      await readAll({
        context: Context.single('user', 'bob'),
        cache: new AsyncStorageCache({ storage }),
      })
    ).toEqual(BOB);
  });

  it('ignores rules an older version saved under the old key, and loads them again', async () => {
    const storage = memoryStorage();
    // What 2.5.0 left behind: raw identifiers, no marker, the old key
    storage.memory.set(
      'zenmanage:zenmanage_rules',
      JSON.stringify({
        value: JSON.stringify(rulesFile(identifierFlags(raw), undefined)),
        expiresAt: null,
      })
    );
    const fetchMock = stubFile(identifierFlags(digest), marker());

    const served = await readAll({
      context: Context.single('user', 'alice'),
      cache: new AsyncStorageCache({ storage }),
    });

    expect(served).toEqual(ALICE);
    expect(rulesFetches(fetchMock)).toBe(1);
    expect(storage.memory.has(STORED_KEY)).toBe(true);
  });

  it('clear removes the saved hashed rules, so the next launch loads them again', async () => {
    const storage = memoryStorage();
    const cache = new AsyncStorageCache({ storage });
    stubFile(identifierFlags(digest), marker());
    await readAll({ context: Context.single('user', 'alice'), cache });
    document.body.innerHTML = '';
    expect(storage.memory.has(STORED_KEY)).toBe(true);

    await cache.clear();

    expect(storage.memory.has(STORED_KEY)).toBe(false);
    const again = stubFile(identifierFlags(digest), marker());

    expect(await readAll({ context: Context.single('user', 'alice'), cache })).toEqual(ALICE);
    expect(rulesFetches(again)).toBe(1);
  });
});
