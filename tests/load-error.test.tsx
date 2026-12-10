import { StrictMode } from 'react';
import { act, render, waitFor } from '@testing-library/react';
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

function StateProbe(): JSX.Element {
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

function renderProvider(manager: MockManager, props: Record<string, unknown> = {}) {
  const client = createMockClient(manager);
  const onError = vi.fn();
  const view = render(
    <FlagsProvider client={client as never} preload onError={onError} {...props}>
      <StateProbe />
    </FlagsProvider>
  );

  return { ...view, onError, client };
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
    const { getByTestId } = render(
      <StrictMode>
        <FlagsProvider client={client as never} preload onError={onError}>
          <StateProbe />
        </FlagsProvider>
      </StrictMode>
    );

    await waitFor(() => expect(getByTestId('error').textContent).toBe('API answered 500'));
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('does not report the same failure again when the provider loads again', async () => {
    const failure = new Error('API answered 500');
    const manager = createFailingManager(failure);
    const { getByTestId, onError, rerender, client } = renderProvider(manager);
    await waitFor(() => expect(getByTestId('error').textContent).toBe('API answered 500'));

    // A new context makes a new manager, which preloads again and finds the same failure
    rerender(
      <FlagsProvider
        client={client as never}
        preload
        onError={onError}
        context={Context.single('user', '1')}
      >
        <StateProbe />
      </FlagsProvider>
    );

    await waitFor(() => expect(manager.all).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(getByTestId('loading').textContent).toBe('false'));
    expect(getByTestId('error').textContent).toBe('API answered 500');
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('reports a different failure as a new one', async () => {
    const manager = createFailingManager(new Error('first'));
    const { getByTestId, onError, rerender, client } = renderProvider(manager);
    await waitFor(() => expect(getByTestId('error').textContent).toBe('first'));

    manager.state.loadError = new Error('second');
    rerender(
      <FlagsProvider
        client={client as never}
        preload
        onError={onError}
        context={Context.single('user', '1')}
      >
        <StateProbe />
      </FlagsProvider>
    );

    await waitFor(() => expect(getByTestId('error').textContent).toBe('second'));
    expect(onError).toHaveBeenCalledTimes(2);
    expect(onError.mock.calls.map(([error]) => (error as Error).message)).toEqual([
      'first',
      'second',
    ]);
  });

  it('has no error when the load succeeded', async () => {
    const manager = createFailingManager(null);
    const { getByTestId, onError } = renderProvider(manager);

    await waitFor(() => expect(getByTestId('ready').textContent).toBe('true'));

    expect(getByTestId('error').textContent).toBe('none');
    expect(onError).not.toHaveBeenCalled();
  });

  it('treats a getLoadError that returns undefined as no failure', async () => {
    const manager = createFailingManager(null);
    manager.getLoadError = vi.fn(() => undefined);
    const { getByTestId, onError } = renderProvider(manager);

    await waitFor(() => expect(getByTestId('ready').textContent).toBe('true'));
    expect(onError).not.toHaveBeenCalled();
  });

  it('reports nothing with an SDK that has no getLoadError (4.x to 5.1)', async () => {
    const manager = createMockManager();
    expect(manager.getLoadError).toBeUndefined();
    const { getByTestId, onError } = renderProvider(manager);

    await waitFor(() => expect(getByTestId('ready').textContent).toBe('true'));

    expect(getByTestId('error').textContent).toBe('none');
    expect(onError).not.toHaveBeenCalled();
  });

  it('still reports a preload that throws', async () => {
    const manager = createFailingManager(null);
    manager.all = vi.fn(async () => {
      throw new Error('network issue');
    });
    const { getByTestId, onError } = renderProvider(manager);

    await waitFor(() => expect(getByTestId('error').textContent).toBe('network issue'));
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('clears the error when a later refresh succeeds', async () => {
    const manager = createFailingManager(new Error('API answered 500'));
    const { getByTestId, onError } = renderProvider(manager);
    await waitFor(() => expect(getByTestId('error').textContent).toBe('API answered 500'));

    manager.state.loadError = null;
    await act(async () => {
      await latest.refresh();
    });

    await waitFor(() => expect(getByTestId('error').textContent).toBe('none'));
    expect(getByTestId('ready').textContent).toBe('true');
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('reports a failed refresh once, and not again when the next preload finds the same error', async () => {
    const manager = createFailingManager(null);
    const refreshFailure = new Error('refresh failed');
    manager.refreshRules = vi.fn(async () => {
      manager.state.loadError = refreshFailure;
      throw refreshFailure;
    });
    const { getByTestId, onError, rerender, client } = renderProvider(manager);
    await waitFor(() => expect(getByTestId('ready').textContent).toBe('true'));

    await act(async () => {
      await expect(latest.refresh()).rejects.toBe(refreshFailure);
    });
    expect(onError).toHaveBeenCalledTimes(1);

    // The SDK still holds the refresh's failure, so the next preload sees the same object
    rerender(
      <FlagsProvider
        client={client as never}
        preload
        onError={onError}
        context={Context.single('user', '1')}
      >
        <StateProbe />
      </FlagsProvider>
    );
    await waitFor(() => expect(manager.all).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(getByTestId('loading').textContent).toBe('false'));

    expect(getByTestId('error').textContent).toBe('refresh failed');
    expect(onError).toHaveBeenCalledTimes(1);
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
    const { getByTestId, onError } = renderProvider(manager, {
      appState,
      minForegroundRefreshIntervalMs: 0,
    });
    await waitFor(() => expect(getByTestId('ready').textContent).toBe('true'));

    await act(async () => {
      toForeground('active');
    });

    await waitFor(() => expect(getByTestId('error').textContent).toBe('foreground refresh failed'));
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('does not read the failure when preload is off', async () => {
    const manager = createFailingManager(new Error('API answered 500'));
    const { getByTestId, onError } = renderProvider(manager, { preload: false });

    await waitFor(() => expect(getByTestId('ready').textContent).toBe('true'));

    expect(manager.getLoadError).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
});
