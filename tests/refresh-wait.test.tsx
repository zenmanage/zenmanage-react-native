import { act, render } from '@testing-library/react';
import { Context } from '@zenmanage/sdk';
import { Activity, type JSX } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFlagsContext } from '../src/context';
import { createReactNativeClient } from '../src/createClient';
import { FlagsProvider } from '../src/FlagsProvider';
import { useFlag, useIdentify } from '../src/hooks';
import type { AppStateLike, FlagsProviderProps } from '../src/types';
import { flagPayload, rulesFile } from './hashed';

// After a failed load, only an explicit refresh may ask the API before the wait is over. These
// tests run the real @zenmanage/sdk; only `fetch`, the clock and the timers are fake. One load
// during an outage is 3 requests over 300 ms, because the SDK tries each load 3 times.

const WAIT = 30_000;
const ONE_LOAD = 3;

type State = ReturnType<typeof useFlagsContext>;

/** An API that serves `value` for the flag, or answers 500 while `down`. */
const api = { down: false, value: 'one', requests: 0, rulesFiles: 0 };

let state: State;
/** `isReady` on each render, so a value that only shows for a moment is seen too. */
const ready: boolean[] = [];
let byHook: ReturnType<typeof useIdentify>;
let emit: (appState: string) => void;

const appState: AppStateLike = {
  addEventListener: (_type, listener) => {
    emit = listener;
    return { remove: () => undefined };
  },
};

function Probe(): JSX.Element {
  state = useFlagsContext();
  ready.push(state.isReady);
  byHook = useIdentify();

  return <span data-testid="value">{useFlag('feature', 'fallback').value}</span>;
}

/** Lets `ms` pass, with everything that happens in it. */
const pass = (ms: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

const foreground = (): Promise<void> => act(async () => emit('active'));

/** Lets a running load fail or succeed, retries included. */
const settle = (): Promise<void> => pass(300);

/** The requests made while `action` ran and the loads it started ended. */
async function requestsDuring(action: () => unknown): Promise<number> {
  const before = api.requests;
  await act(async () => {
    await action();
  });
  await settle();

  return api.requests - before;
}

/** What a promise rejects with, or undefined. Watched at once, so it is never unhandled. */
const rejection = (promise: Promise<void>): Promise<unknown> =>
  promise.then(
    () => undefined,
    (error: unknown) => error
  );

const inActivity = (mode: 'visible' | 'hidden') => (
  <Activity mode={mode}>
    <FlagsProvider environmentToken="mob_example" enableUsageReporting={false} appState={appState}>
      <Probe />
    </FlagsProvider>
  </Activity>
);

async function mount(props: Partial<FlagsProviderProps> = {}) {
  const onError = vi.fn();
  const element = (extra: Partial<FlagsProviderProps> = {}) => (
    <FlagsProvider
      environmentToken={props.client ? undefined : 'mob_example'}
      enableUsageReporting={false}
      appState={appState}
      minForegroundRefreshIntervalMs={0}
      onError={onError}
      {...props}
      {...extra}
    >
      <Probe />
    </FlagsProvider>
  );
  const view = render(element());
  await settle();

  return {
    onError,
    unmount: view.unmount,
    rerender: (extra: Partial<FlagsProviderProps>) =>
      act(async () => view.rerender(element(extra))),
    value: () => view.getByTestId('value').textContent,
  };
}

/** A provider with rules, whose API then went down and failed a foreground refresh. */
async function mountInOutage(props: Partial<FlagsProviderProps> = {}) {
  const view = await mount(props);
  expect(view.value()).toBe('one');

  api.down = true;
  // The failure lands 300 ms after the event, and `requestsDuring` returns right then
  expect(await requestsDuring(() => emit('active'))).toBe(ONE_LOAD);
  expect(view.onError).toHaveBeenCalledTimes(1);

  return view;
}

/** A provider whose first load failed, with a refresh put off until the wait is over. */
async function mountWithFailedLoad(props: Partial<FlagsProviderProps> = {}) {
  api.down = true;
  const view = await mount(props);
  expect(api.requests).toBe(ONE_LOAD);
  expect(await requestsDuring(() => emit('active'))).toBe(0);

  return view;
}

/** Checks that a refresh that was put off runs `ms` after the first load failed, not sooner. */
async function expectWait(ms: number): Promise<void> {
  // `requestsDuring` has let 300 ms of it pass
  await pass(ms - 301);
  expect(api.requests).toBe(ONE_LOAD);
  await pass(1);
  expect(api.requests).toBeGreaterThan(ONE_LOAD);
}

const clientWithTtl = (cacheTtl: number) =>
  createReactNativeClient({
    environmentToken: 'mob_example',
    cacheTtl,
    enableUsageReporting: false,
  });

function recover(): void {
  api.down = false;
  api.value = 'two';
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-28T12:00:00Z'));
  Object.assign(api, { down: false, value: 'one', requests: 0, rulesFiles: 0 });

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      api.requests++;
      if (api.down) {
        return new Response('', { status: 500 });
      }

      if (url.includes('/v1/flag-json')) {
        const data = { cdn: 'https://cdn.example.com', path: '/rules.json' };
        return new Response(JSON.stringify({ data }));
      }

      api.rulesFiles++;
      const flags = [flagPayload('feature', 'string', { string: api.value })];
      return new Response(JSON.stringify(rulesFile(flags, undefined)));
    })
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('foreground refresh after a failed load', () => {
  it('makes no request during the wait, and one refresh when it is over', async () => {
    const view = await mountInOutage();

    for (let event = 0; event < 10; event++) {
      expect(await requestsDuring(() => emit('active'))).toBe(0);
    }
    expect(view.onError).toHaveBeenCalledTimes(1);
    expect(view.value()).toBe('one');

    recover();
    await pass(WAIT - 3_000 - 1);
    expect(api.rulesFiles).toBe(1);

    await pass(1);
    expect(api.rulesFiles).toBe(2);
    expect(view.value()).toBe('two');
    expect(state.error).toBeNull();

    // Only that one
    await pass(5 * WAIT);
    expect(api.rulesFiles).toBe(2);
  });

  it('tries once at the end of the wait when the API is still down, then stops', async () => {
    const view = await mountInOutage();
    await foreground();

    expect(await requestsDuring(() => vi.advanceTimersByTimeAsync(WAIT))).toBe(ONE_LOAD);
    expect(view.onError).toHaveBeenCalledTimes(2);

    expect(await requestsDuring(() => vi.advanceTimersByTimeAsync(5 * WAIT))).toBe(0);
  });

  it('does nothing by itself when nothing asked during the wait', async () => {
    await mountInOutage();

    expect(await requestsDuring(() => vi.advanceTimersByTimeAsync(5 * WAIT))).toBe(0);
  });

  it('refreshes at once after the wait', async () => {
    const view = await mountInOutage();
    await pass(WAIT);
    recover();

    await foreground();

    expect(view.value()).toBe('two');
    expect(api.rulesFiles).toBe(2);
  });

  it('is not lost to minForegroundRefreshIntervalMs', async () => {
    const view = await mountInOutage({ minForegroundRefreshIntervalMs: 10 * WAIT });
    recover();
    await pass(10_000);

    // Inside the throttle and inside the wait
    await foreground();
    expect(api.rulesFiles).toBe(1);

    await pass(WAIT);
    expect(view.value()).toBe('two');
  });

  it('still keeps minForegroundRefreshIntervalMs between two refreshes that work', async () => {
    await mount({ minForegroundRefreshIntervalMs: WAIT });

    await foreground();
    await foreground();
    expect(api.rulesFiles).toBe(2);

    await pass(WAIT);
    await foreground();
    expect(api.rulesFiles).toBe(3);
  });

  it('is retried when it came while a refresh was running that then failed', async () => {
    await mount();
    api.down = true;

    expect(
      await requestsDuring(() => {
        emit('active');
        emit('active');
      })
    ).toBe(ONE_LOAD);

    expect(await requestsDuring(() => vi.advanceTimersByTimeAsync(WAIT))).toBe(ONE_LOAD);
    expect(await requestsDuring(() => vi.advanceTimersByTimeAsync(5 * WAIT))).toBe(0);
  });

  it('refreshes when the app was suspended for longer than the wait and its timer stood still', async () => {
    const view = await mountInOutage();
    await foreground();
    recover();

    // The clock moves on, the timers don't
    vi.setSystemTime(Date.now() + 10 * WAIT);
    await foreground();
    expect(view.value()).toBe('two');

    await pass(WAIT);
    expect(api.rulesFiles).toBe(2);
  });
});

describe('interval refresh after a failed load', () => {
  it('skips the ticks in the wait and refreshes once when it is over', async () => {
    const view = await mount({ backgroundRefreshIntervalMs: 4_000 });
    api.down = true;

    // Fails at 4.0 s after the last tick, so the wait covers the next 7 ticks
    expect(await requestsDuring(() => vi.advanceTimersByTimeAsync(4_000))).toBe(ONE_LOAD);
    expect(await requestsDuring(() => vi.advanceTimersByTimeAsync(WAIT - 1_000))).toBe(0);
    expect(view.onError).toHaveBeenCalledTimes(1);

    expect(await requestsDuring(() => vi.advanceTimersByTimeAsync(1_000))).toBe(ONE_LOAD);
    expect(view.onError).toHaveBeenCalledTimes(2);

    recover();
    await pass(WAIT);
    expect(view.value()).toBe('two');
  });

  it('works as before once a load has worked', async () => {
    await mount({ backgroundRefreshIntervalMs: 10_000 });

    await pass(30_000);

    expect(api.rulesFiles).toBe(4);
  });

  it('keeps its rhythm when the context changes', async () => {
    const view = await mount({ backgroundRefreshIntervalMs: 10_000 });
    await pass(9_000);
    await view.rerender({ context: Context.single('user', 'alice') });
    const before = api.rulesFiles;

    await pass(1_000);

    expect(api.rulesFiles).toBe(before + 1);
  });
});

describe('identify and clearIdentity after a failed load', () => {
  const alice = Context.single('user', 'alice');

  it.each([
    ['identify()', () => state.identify(alice)],
    ['clearIdentity()', () => state.clearIdentity()],
    ['identify() from useIdentify', () => byHook.identify(alice)],
    ['clearIdentity() from useIdentify', () => byHook.clearIdentity()],
  ])('%s rejects with the kept error during the wait, and is retried', async (_name, call) => {
    const view = await mountInOutage({ context: Context.single('user', 'bob') });
    const kept = state.manager.getLoadError();
    expect(kept).toBeInstanceOf(Error);

    let error: unknown;
    expect(await requestsDuring(async () => (error = await rejection(call())))).toBe(0);

    expect(error).toBe(kept);
    expect(state.currentContext?.getIdentifier()).not.toBe('bob');
    expect(state.error).toBe(kept);
    expect(view.onError).toHaveBeenCalledTimes(1);
    expect(view.value()).toBe('one');

    recover();
    await pass(WAIT);
    expect(view.value()).toBe('two');
    expect(api.rulesFiles).toBe(2);
  });

  it('keeps the error with preload off, where no preload would set it again', async () => {
    await mountInOutage({ preload: false });
    const kept = state.manager.getLoadError();

    await act(async () => void (await rejection(state.identify(alice))));

    expect(state.error).toBe(kept);
    expect(state.isReady).toBe(true);
  });

  it.each([
    ['identify', () => state.identify(alice, { refresh: true })],
    ['clearIdentity', () => state.clearIdentity({ refresh: true })],
    ['identify from useIdentify', () => byHook.identify(alice, true)],
    ['clearIdentity from useIdentify', () => byHook.clearIdentity(true)],
  ])('%s with an explicit true asks at once', async (_name, call) => {
    const view = await mountInOutage();
    recover();

    await act(async () => call());

    expect(api.rulesFiles).toBe(2);
    expect(view.value()).toBe('two');
  });

  it('changes the context without a refresh or a retry with refresh: false', async () => {
    await mountInOutage();

    expect(await requestsDuring(() => state.identify(alice, { refresh: false }))).toBe(0);
    expect(state.currentContext?.getIdentifier()).toBe('alice');
    expect(await requestsDuring(() => vi.advanceTimersByTimeAsync(WAIT - 1_000))).toBe(0);
  });

  it('refreshes at once after the wait, and when nothing has failed', async () => {
    await mount();
    await act(async () => state.identify(alice));
    expect(api.rulesFiles).toBe(2);

    api.down = true;
    await requestsDuring(() => emit('active'));
    await pass(WAIT);
    recover();
    await act(async () => state.clearIdentity());

    expect(api.rulesFiles).toBe(3);
  });

  it('does not restart the wait with the new context', async () => {
    await mountInOutage();
    const before = api.requests;
    await pass(20_000);
    await act(async () => void (await rejection(state.identify(alice))));

    await pass(9_999);
    expect(api.requests).toBe(before);
    await pass(1);
    expect(api.requests).toBe(before + 1);
  });
});

describe('explicit refresh during the wait', () => {
  it('asks at once, and a success ends the wait', async () => {
    const view = await mountInOutage();
    await foreground();
    recover();

    await act(async () => state.refresh());
    expect(view.value()).toBe('two');
    expect(api.rulesFiles).toBe(2);

    // The refresh that was put off isn't needed any more, and a new event isn't put off
    await pass(WAIT);
    expect(api.rulesFiles).toBe(2);
    await foreground();
    expect(api.rulesFiles).toBe(3);
  });

  it('starts the wait again when it fails, and is reported', async () => {
    const view = await mountInOutage();
    await foreground();
    await pass(20_000);

    let error: unknown;
    expect(
      await requestsDuring(() => void rejection(state.refresh()).then((reason) => (error = reason)))
    ).toBe(ONE_LOAD);
    expect(error).toBe(state.manager.getLoadError());
    expect(view.onError).toHaveBeenCalledTimes(2);

    // 30 s from the second failure, not from the first
    expect(await requestsDuring(() => vi.advanceTimersByTimeAsync(WAIT - 301))).toBe(0);
    recover();
    await pass(1);
    expect(view.value()).toBe('two');
  });

  it('does not start a second refresh when the wait ends while it is running', async () => {
    await mountInOutage();
    await foreground();
    await pass(WAIT - 100);

    // The old wait ends 100 ms into this load
    expect(await requestsDuring(() => void rejection(state.refresh()))).toBe(ONE_LOAD);
    expect(await requestsDuring(() => vi.advanceTimersByTimeAsync(WAIT))).toBe(ONE_LOAD);
  });
});

describe('explicit refreshes at once', () => {
  it('reports each failed load once, however many calls shared it', async () => {
    const view = await mount();
    api.down = true;

    const errors: unknown[] = [];
    expect(
      await requestsDuring(async () => {
        for (let call = 0; call < 3; call++) {
          void rejection(state.refresh()).then((error) => errors.push(error));
          void rejection(state.identify(Context.single('user', 'alice'), { refresh: true })).then(
            (error) => errors.push(error)
          );
        }
        await vi.advanceTimersByTimeAsync(300);
      })
    ).toBe(2 * ONE_LOAD);

    // The first call has a load of its own, and the SDK gives the other five one after it
    expect(errors).toHaveLength(6);
    expect(new Set(errors).size).toBe(2);
    expect(view.onError.mock.calls.map(([error]) => error as unknown)).toEqual([
      ...new Set(errors),
    ]);
  });

  it('makes two loads when the API works', async () => {
    await mount();

    await act(async () => {
      await Promise.all([1, 2, 3, 4, 5].map(() => state.refresh()));
    });

    expect(api.rulesFiles).toBe(3);
  });
});

describe('isReady when the context changes after a failed load', () => {
  it.each([
    ['identify()', () => rejection(state.identify(Context.single('user', 'alice')))],
    [
      'identify() after the wait',
      async () => {
        await vi.advanceTimersByTimeAsync(WAIT);
        void rejection(state.identify(Context.single('user', 'alice')));
      },
    ],
  ])('stays true with %s while the SDK still has rules', async (_name, change) => {
    const view = await mountInOutage();
    ready.length = 0;

    await requestsDuring(change);

    expect(state.currentContext?.getIdentifier()).toBe('alice');
    expect(ready.length).toBeGreaterThan(0);
    expect(ready).not.toContain(false);
    expect(state.error).toBe(state.manager.getLoadError());
    expect(state.isLoading).toBe(false);
    expect(view.value()).toBe('one');
  });

  it('is true again when the reload for the new context is the load that fails', async () => {
    const view = await mount({ cacheTtl: 5 });
    await pass(5_001);
    api.down = true;

    await view.rerender({ cacheTtl: 5, context: Context.single('user', 'alice') });
    await settle();

    expect(state.error).toBe(state.manager.getLoadError());
    expect(state.error).not.toBeNull();
    expect(state.isReady).toBe(true);
    expect(view.value()).toBe('one');
  });

  it('stays false when no load has worked yet', async () => {
    await mountWithFailedLoad();
    ready.length = 0;

    await requestsDuring(() => rejection(state.identify(Context.single('user', 'alice'))));

    expect(ready).not.toContain(true);
    expect(state.isLoading).toBe(false);
    expect(state.error).not.toBeNull();
  });
});

describe('which failures start the wait', () => {
  it.each([
    ['preload', true],
    ["hook's read", false],
  ])('a failed %s', async (_name, preload) => {
    const view = await mountWithFailedLoad({ preload });

    recover();
    await pass(WAIT);
    expect(view.value()).toBe('two');
    expect(state.isReady).toBe(true);
    expect(view.onError).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['preload', true],
    ["hook's read", false],
  ])('a %s that is still running when a refresh is asked for', async (_name, preload) => {
    api.down = true;
    const onError = vi.fn();
    render(
      <FlagsProvider
        environmentToken="mob_example"
        enableUsageReporting={false}
        appState={appState}
        preload={preload}
        onError={onError}
      >
        <Probe />
      </FlagsProvider>
    );

    let error: unknown;
    expect(
      await requestsDuring(() => {
        void rejection(state.identify(Context.single('user', 'alice'))).then(
          (reason) => (error = reason)
        );
        emit('active');
      })
    ).toBe(ONE_LOAD);

    expect(error).toBe(state.manager.getLoadError());
    expect(onError).toHaveBeenCalledTimes(1);
    expect(await requestsDuring(() => vi.advanceTimersByTimeAsync(WAIT))).toBe(ONE_LOAD);
  });
});

describe('several refreshes at once', () => {
  it('foreground, interval and identify make one load in an outage', async () => {
    const view = await mount({ backgroundRefreshIntervalMs: 60_000 });
    await pass(60_000 - 301);
    api.down = true;

    const errors: unknown[] = [];
    expect(
      await requestsDuring(async () => {
        emit('active');
        await vi.advanceTimersByTimeAsync(1);
        for (const id of ['alice', 'bob', 'carol']) {
          void rejection(state.identify(Context.single('user', id))).then((e) => errors.push(e));
        }
      })
    ).toBe(ONE_LOAD);

    const kept = state.manager.getLoadError();
    expect(errors).toEqual([kept, kept, kept]);
    expect(view.onError).toHaveBeenCalledTimes(1);
  });

  it('foreground events make one load when the API works', async () => {
    await mount();

    await act(async () => {
      emit('active');
      emit('active');
      emit('active');
    });

    expect(api.rulesFiles).toBe(2);
    await pass(WAIT);
    expect(api.rulesFiles).toBe(2);
  });

  it('identify calls during a load share one that starts after it', async () => {
    await mount();

    await act(async () => {
      emit('active');
      await Promise.all(
        ['alice', 'bob', 'carol'].map((id) => state.identify(Context.single('user', id)))
      );
    });

    expect(api.rulesFiles).toBe(3);
  });
});

describe('the length of the wait', () => {
  it.each<[string, number, () => Partial<FlagsProviderProps>]>([
    ['cacheTtl when that is shorter than 30 seconds', 5_000, () => ({ cacheTtl: 5 })],
    ['30 seconds when cacheTtl is longer', WAIT, () => ({ cacheTtl: 600 })],
    [
      '30 seconds with a client, whose cacheTtl the provider cannot see',
      WAIT,
      () => ({ client: clientWithTtl(600), cacheTtl: 5 }),
    ],
  ])('is %s', async (_name, wait, props) => {
    await mountWithFailedLoad(props());

    await expectWait(wait);
  });

  it("leaves a client's own shorter wait to the SDK, whose reads may ask when that is over", async () => {
    await mountWithFailedLoad({ client: clientWithTtl(5) });
    const identify = (id: string) => () =>
      void rejection(state.identify(Context.single('user', id)));

    // Inside the SDK's 5 seconds nothing asks, the preload for the new context included
    expect(await requestsDuring(identify('alice'))).toBe(0);

    // After them the SDK lets that preload ask: one load, and none from identify() itself
    await pass(5_000);
    expect(await requestsDuring(identify('bob'))).toBe(ONE_LOAD);

    // Which is a new failure, so the SDK waits again
    expect(await requestsDuring(identify('carol'))).toBe(0);
  });

  it('is not longer when the clock is set back', async () => {
    const view = await mountInOutage();
    await pass(10_000);
    await foreground();
    recover();

    vi.setSystemTime(Date.now() - 3_600_000);
    await pass(WAIT - 10_000);

    expect(view.value()).toBe('two');
  });

  it('does not let a clock that was set back stop the next foreground refresh', async () => {
    const view = await mountInOutage({ minForegroundRefreshIntervalMs: WAIT });
    recover();

    vi.setSystemTime(Date.now() - 3_600_000);
    await foreground();

    expect(view.value()).toBe('two');
  });
});

describe('a refresh that was put off', () => {
  it('is replaced by a read that loads the rules first, and the other hooks see them', async () => {
    const view = await mountInOutage();
    await foreground();
    recover();

    // The SDK's own wait ends with the clock, before the provider's timer
    vi.setSystemTime(Date.now() + WAIT + 1);
    await act(async () => {
      const { manager, checkLoadError } = state;
      await manager.single('feature', 'fallback');
      checkLoadError(manager);
    });

    expect(view.value()).toBe('two');
    await pass(WAIT);
    expect(api.rulesFiles).toBe(2);
  });

  it('does not run after the provider unmounted, and leaves no timer', async () => {
    const view = await mountInOutage();
    await foreground();
    expect(vi.getTimerCount()).toBe(1);

    view.unmount();

    expect(vi.getTimerCount()).toBe(0);
    expect(await requestsDuring(() => vi.advanceTimersByTimeAsync(5 * WAIT))).toBe(0);
  });

  it('runs when React shows the provider again, if its turn came while hidden', async () => {
    const view = render(inActivity('visible'));
    await settle();

    let endRead: () => void = () => undefined;
    await act(async () => {
      state.trackRead?.(new Promise<void>((resolve) => (endRead = resolve)));
      emit('active');
    });
    await act(async () => view.rerender(inActivity('hidden')));
    await act(async () => endRead());
    expect(api.rulesFiles).toBe(1);

    await act(async () => view.rerender(inActivity('visible')));
    expect(api.rulesFiles).toBe(2);
  });

  it('keeps the rest of its wait when React hides the provider and shows it again', async () => {
    api.down = true;
    const view = render(inActivity('visible'));
    await settle();
    await foreground();

    await act(async () => view.rerender(inActivity('hidden')));
    expect(vi.getTimerCount()).toBe(0);
    await pass(10_000);
    await act(async () => view.rerender(inActivity('visible')));
    recover();

    await pass(WAIT - 10_001);
    expect(api.rulesFiles).toBe(0);
    await pass(1);
    expect(api.rulesFiles).toBe(1);
  });

  it.each([
    ['unmounted', true],
    ['got another client', false],
  ])('does not run once the load before it ends when the provider %s', async (_name, unmounts) => {
    const client = clientWithTtl(600);
    const flags = client.flags();
    const refreshes = vi.spyOn(Object.getPrototypeOf(flags) as typeof flags, 'refreshRules');
    const view = await mount({ client });

    // identify() waits for this read of the rules, then has a refresh of its own
    let result: unknown = 'pending';
    let endRead: () => void = () => undefined;
    await act(async () => {
      state.trackRead?.(new Promise<void>((resolve) => (endRead = resolve)));
      void rejection(state.identify(Context.single('user', 'alice'))).then(
        (error) => (result = error)
      );
      emit('active');
    });

    if (unmounts) {
      view.unmount();
    } else {
      await view.rerender({ client: clientWithTtl(600) });
    }
    await act(async () => endRead());
    await settle();

    expect(refreshes).not.toHaveBeenCalled();
    // The context changed and there is nothing left to refresh, so the call just ends
    expect(result).toBeUndefined();
    refreshes.mockRestore();
  });

  it('leaves no timer when the load fails after the provider unmounted', async () => {
    const view = await mount();
    api.down = true;
    await foreground();

    view.unmount();
    await settle();

    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not run for a client that was replaced, and the new one does not wait', async () => {
    const view = await mountInOutage();
    await foreground();

    recover();
    await view.rerender({ environmentToken: 'mob_other' });
    expect(vi.getTimerCount()).toBe(0);
    expect(view.value()).toBe('two');

    const before = api.rulesFiles;
    await foreground();
    expect(api.rulesFiles).toBe(before + 1);
    await pass(5 * WAIT);
    expect(api.rulesFiles).toBe(before + 1);
  });
});
