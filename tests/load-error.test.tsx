import { StrictMode } from 'react';
import { act, render, waitFor, type RenderResult } from '@testing-library/react';
import { Context } from '@zenmanage/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FlagsProvider } from '../src/FlagsProvider';
import { useFlagsContext } from '../src/context';
import { useFlag } from '../src/hooks';
import type { AppStateLike } from '../src/types';
import { createMockClient, createMockManager, type MockManager } from './test-utils';

/**
 * `all()` and `single()` don't reject when the rules can't be loaded: they serve defaults, and
 * `@zenmanage/sdk` 5.2.0 keeps the failure for `getLoadError()`. The provider reads it after a
 * preload so a failed load shows as `error` and `onError`.
 */

type Probe = ReturnType<typeof useFlagsContext>;

let latest: Probe;

/** A second read, mounted on demand: it is the read that loads the rules lazily. */
function LateRead(): JSX.Element {
  const flag = useFlag('late', 'fallback');

  return <span data-testid="late">{flag.value}</span>;
}

function StateProbe({ withLateRead = false }: { withLateRead?: boolean }): JSX.Element {
  latest = useFlagsContext();
  const flag = useFlag('feature', 'fallback');

  return (
    <div>
      <span data-testid="ready">{String(latest.isReady)}</span>
      <span data-testid="loading">{String(latest.isLoading)}</span>
      <span data-testid="error">{latest.error?.message ?? 'none'}</span>
      <span data-testid="hook-error">{flag.error?.message ?? 'none'}</span>
      <span data-testid="hook-loading">{String(flag.isLoading)}</span>
      <span data-testid="value">{flag.value}</span>
      {withLateRead ? <LateRead /> : null}
    </div>
  );
}

interface FailingManager extends MockManager {
  state: { loadError: Error | null };
}

/**
 * A manager that, like the SDK, serves defaults and keeps the failure of its last load. Copies
 * (`withContext()`) are new objects that share the failure, as the SDK's copies share their rules.
 */
function createFailingManager(initial: Error | null): FailingManager {
  const state = { loadError: initial };
  const make = (): FailingManager => {
    const manager = createMockManager() as FailingManager;
    manager.state = state;
    manager.getLoadError = vi.fn(() => state.loadError);
    return manager;
  };

  const root = make();
  root.withContext.mockImplementation(() => {
    const copy = make();
    copy.all = root.all;
    copy.refreshRules = root.refreshRules;
    return copy;
  });

  return root;
}

type Props = Record<string, unknown>;

function renderProvider(manager: MockManager, props: Props = {}) {
  const client = createMockClient(manager);
  const onError = vi.fn();
  const element = (extra: Props = {}, withLateRead = false) => (
    <FlagsProvider client={client as never} preload onError={onError} {...props} {...extra}>
      <StateProbe withLateRead={withLateRead} />
    </FlagsProvider>
  );
  const view = render(element());

  return {
    ...view,
    onError,
    /** Gives the provider another context, which makes a new manager that preloads again. */
    async reloadWithUser(userId: string): Promise<void> {
      const callsBefore = manager.all.mock.calls.length;
      view.rerender(element({ context: Context.single('user', userId) }));
      await waitFor(() => expect(manager.all.mock.calls.length).toBeGreaterThan(callsBefore));
      await waitFor(() => expect(view.getByTestId('loading').textContent).toBe('false'));
    },
    /** Mounts a second read, which loads the rules lazily when the first load didn't. */
    async mountLateRead(): Promise<void> {
      view.rerender(element({}, true));
      await waitFor(() => expect(manager.single).toHaveBeenCalledWith('late', 'fallback'));
    },
  };
}

async function expectError(view: RenderResult, message: string): Promise<void> {
  await waitFor(() => expect(view.getByTestId('error').textContent).toBe(message));
}

async function expectReadyWithoutError(view: RenderResult): Promise<void> {
  await waitFor(() => expect(view.getByTestId('ready').textContent).toBe('true'));
  expect(view.getByTestId('error').textContent).toBe('none');
}

afterEach(() => {
  vi.useRealTimers();
});

describe('FlagsProvider load error reporting', () => {
  it('sets error and calls onError once after a failed load, and serves the default', async () => {
    const failure = new Error('API answered 500');
    const manager = createFailingManager(failure);
    const { getByTestId, onError } = renderProvider(manager);

    await waitFor(() => expect(getByTestId('loading').textContent).toBe('false'));
    await waitFor(() => expect(getByTestId('hook-loading').textContent).toBe('false'));

    expect(latest.error).toBe(failure);
    expect(getByTestId('hook-error').textContent).toBe('API answered 500');
    expect(getByTestId('value').textContent).toBe('fallback');
    expect(getByTestId('ready').textContent).toBe('false');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(failure);
  });

  it('reports the failure once in StrictMode, which runs the preload twice', async () => {
    const manager = createFailingManager(new Error('API answered 500'));
    const client = createMockClient(manager);
    const onError = vi.fn();
    const view = render(
      <StrictMode>
        <FlagsProvider client={client as never} preload onError={onError}>
          <StateProbe />
        </FlagsProvider>
      </StrictMode>
    );

    await expectError(view, 'API answered 500');
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('does not report the same failure again when the provider loads again', async () => {
    const manager = createFailingManager(new Error('API answered 500'));
    const view = renderProvider(manager);
    await expectError(view, 'API answered 500');

    await view.reloadWithUser('1');

    await expectError(view, 'API answered 500');
    expect(view.onError).toHaveBeenCalledTimes(1);
  });

  it('reports a different failure as a new one', async () => {
    const manager = createFailingManager(new Error('first'));
    const view = renderProvider(manager);
    await expectError(view, 'first');

    manager.state.loadError = new Error('second');
    await view.reloadWithUser('1');

    await expectError(view, 'second');
    expect(view.onError.mock.calls.map(([error]) => (error as Error).message)).toEqual([
      'first',
      'second',
    ]);
  });

  it('reports a failure that reuses the same Error instance after a success', async () => {
    const reused = new Error('API answered 500');
    const manager = createFailingManager(reused);
    const view = renderProvider(manager);
    await expectError(view, 'API answered 500');

    manager.state.loadError = null;
    await view.reloadWithUser('1');
    await expectReadyWithoutError(view);

    manager.state.loadError = reused;
    await view.reloadWithUser('2');

    await expectError(view, 'API answered 500');
    expect(view.onError).toHaveBeenCalledTimes(2);
  });

  it('has no error when the load succeeded', async () => {
    const view = renderProvider(createFailingManager(null));

    await expectReadyWithoutError(view);
    expect(view.onError).not.toHaveBeenCalled();
  });

  it('treats a getLoadError that returns undefined as no failure', async () => {
    const manager = createFailingManager(null);
    manager.getLoadError = vi.fn(() => undefined);
    const view = renderProvider(manager);

    await expectReadyWithoutError(view);
    expect(view.onError).not.toHaveBeenCalled();
  });

  it('reports nothing with an SDK that has no getLoadError (4.x to 5.1)', async () => {
    const manager = createMockManager();
    expect(manager.getLoadError).toBeUndefined();
    const view = renderProvider(manager);

    await expectReadyWithoutError(view);
    expect(view.onError).not.toHaveBeenCalled();
  });

  it('still reports a preload that throws', async () => {
    const manager = createFailingManager(null);
    manager.all = vi.fn(async () => {
      throw new Error('network issue');
    });
    const view = renderProvider(manager);

    await expectError(view, 'network issue');
    expect(view.onError).toHaveBeenCalledTimes(1);
  });
});

describe('FlagsProvider load error reporting after the preload', () => {
  /** A read that loads the rules lazily and fails to, as the SDK's `single()` does. */
  function failOnRead(manager: FailingManager, key: string, failure: Error): void {
    const read = manager.single.getMockImplementation()!;
    manager.single.mockImplementation(async (name: string, defaultValue?: never) => {
      if (name === key) {
        manager.state.loadError = failure;
      }

      return read(name, defaultValue);
    });
  }

  it('reports a lazy load that fails with preload off: error is set, onError once, isReady unchanged', async () => {
    const failure = new Error('API answered 500');
    const manager = createFailingManager(null);
    failOnRead(manager, 'feature', failure);
    const view = renderProvider(manager, { preload: false });

    await expectError(view, 'API answered 500');

    expect(view.getByTestId('ready').textContent).toBe('true');
    expect(view.getByTestId('value').textContent).toBe('fallback');
    expect(view.onError).toHaveBeenCalledTimes(1);
    expect(view.onError).toHaveBeenCalledWith(failure);
  });

  it('reports a reload after cacheTtl that fails, once, and leaves isReady as it was', async () => {
    const failure = new Error('reload failed');
    const manager = createFailingManager(null);
    failOnRead(manager, 'late', failure);
    const view = renderProvider(manager);
    await expectReadyWithoutError(view);

    await view.mountLateRead();

    await expectError(view, 'reload failed');
    expect(view.getByTestId('ready').textContent).toBe('true');
    expect(view.onError).toHaveBeenCalledTimes(1);

    // Another read that finds the same failure doesn't report it again
    await view.reloadWithUser('1');
    expect(view.onError).toHaveBeenCalledTimes(1);
  });

  it('clears an error the SDK held once a later read loads the rules', async () => {
    const manager = createFailingManager(new Error('API answered 500'));
    const view = renderProvider(manager);
    await expectError(view, 'API answered 500');

    expect(view.getByTestId('ready').textContent).toBe('false');

    manager.state.loadError = null;
    await view.mountLateRead();

    // The read that worked clears the error and makes the provider ready again
    await expectReadyWithoutError(view);
    expect(view.onError).toHaveBeenCalledTimes(1);
  });

  it('keeps the error of a failed preload when the SDK has no getLoadError and a read succeeds', async () => {
    const manager = createMockManager();
    manager.all = vi.fn(async () => {
      throw new Error('network issue');
    });
    const view = renderProvider(manager);
    await expectError(view, 'network issue');

    await view.mountLateRead();

    expect(view.getByTestId('error').textContent).toBe('network issue');
  });
});

describe('FlagsProvider load error reporting for refreshes', () => {
  it('clears the error when a later refresh succeeds', async () => {
    const manager = createFailingManager(new Error('API answered 500'));
    const view = renderProvider(manager);
    await expectError(view, 'API answered 500');

    manager.state.loadError = null;
    await act(async () => {
      await latest.refresh();
    });

    await expectReadyWithoutError(view);
    expect(view.onError).toHaveBeenCalledTimes(1);
  });

  it('reports a failed refresh once, and not again when the next preload finds the same error', async () => {
    const manager = createFailingManager(null);
    const refreshFailure = new Error('refresh failed');
    manager.refreshRules = vi.fn(async () => {
      manager.state.loadError = refreshFailure;
      throw refreshFailure;
    });
    const view = renderProvider(manager);
    await expectReadyWithoutError(view);

    await act(async () => {
      await expect(latest.refresh()).rejects.toBe(refreshFailure);
    });
    expect(view.onError).toHaveBeenCalledTimes(1);

    // The SDK still holds the refresh's failure, so the next preload sees the same object
    await view.reloadWithUser('1');

    await expectError(view, 'refresh failed');
    expect(view.onError).toHaveBeenCalledTimes(1);
  });

  it('reports every failed refresh, even when the same Error instance is thrown each time', async () => {
    const manager = createFailingManager(null);
    const reused = new Error('refresh failed');
    manager.refreshRules = vi.fn(async () => {
      manager.state.loadError = reused;
      throw reused;
    });
    const view = renderProvider(manager);
    await expectReadyWithoutError(view);

    for (let attempt = 0; attempt < 2; attempt++) {
      await act(async () => {
        await expect(latest.refresh()).rejects.toBe(reused);
      });
    }

    expect(view.onError).toHaveBeenCalledTimes(2);
    expect(view.getByTestId('error').textContent).toBe('refresh failed');
    expect(view.getByTestId('ready').textContent).toBe('true');
  });

  it('reports a refresh that rejects with a non-Error once, as the SDK wraps it', async () => {
    const manager = createFailingManager(null);
    const wrapped = new Error('boom');
    manager.refreshRules = vi.fn(async () => {
      // As `@zenmanage/sdk` does: it keeps its own Error for a value that isn't one
      manager.state.loadError = wrapped;
      throw 'boom';
    });
    const view = renderProvider(manager);
    await expectReadyWithoutError(view);

    await act(async () => {
      await expect(latest.refresh()).rejects.toBe(wrapped);
    });
    await view.reloadWithUser('1');

    await expectError(view, 'boom');
    expect(view.onError).toHaveBeenCalledTimes(1);
    expect(view.onError).toHaveBeenCalledWith(wrapped);
  });

  it('reports a refresh that returns while the SDK still holds a failure, once', async () => {
    const manager = createFailingManager(null);
    const heldFailure = new Error('a newer load failed');
    manager.refreshRules = vi.fn(async () => {
      manager.state.loadError = heldFailure;
    });
    const view = renderProvider(manager);
    await expectReadyWithoutError(view);
    const revisionBefore = latest.revision;

    await act(async () => {
      await latest.refresh();
      await latest.refresh();
    });

    await expectError(view, 'a newer load failed');
    expect(view.onError).toHaveBeenCalledTimes(1);
    expect(view.onError).toHaveBeenCalledWith(heldFailure);
    expect(view.getByTestId('ready').textContent).toBe('true');
    expect(latest.revision).toBeGreaterThan(revisionBefore);
  });

  it('reports a failed foreground refresh once', async () => {
    const manager = createFailingManager(null);
    manager.refreshRules = vi.fn(async () => {
      throw new Error('foreground refresh failed');
    });
    let toForeground: (state: string) => void = () => undefined;
    const appState: AppStateLike = {
      addEventListener: (_type, listener) => {
        toForeground = listener;
        return { remove: () => undefined };
      },
    };
    const view = renderProvider(manager, { appState, minForegroundRefreshIntervalMs: 0 });
    await expectReadyWithoutError(view);

    await act(async () => {
      toForeground('active');
    });

    await expectError(view, 'foreground refresh failed');
    expect(view.onError).toHaveBeenCalledTimes(1);
  });

  it('does not read the failure when preload is off and nothing has read yet', async () => {
    const manager = createFailingManager(new Error('API answered 500'));
    const client = createMockClient(manager);
    const onError = vi.fn();
    render(
      <FlagsProvider client={client as never} preload={false} onError={onError}>
        {null}
      </FlagsProvider>
    );

    await waitFor(() => expect(client.flags).toHaveBeenCalled());

    expect(manager.getLoadError).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
});
