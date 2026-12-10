import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FlagsProvider } from '../src/FlagsProvider';
import { AppState, appStateListenerCount, emitAppState, resetAppState } from './mocks/react-native';
import { createMockClient, createMockManager } from './test-utils';

// No `appState` prop anywhere in this file: the provider has to find React Native's own
// AppState. Every other test passes an adapter, so none of them would notice if it didn't.
describe('foreground refresh with the default AppState', () => {
  beforeEach(() => {
    resetAppState();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function renderProvider(props: Record<string, unknown> = {}) {
    const manager = createMockManager({});
    const client = createMockClient(manager);

    const view = render(
      <FlagsProvider
        client={client as never}
        preload={false}
        minForegroundRefreshIntervalMs={0}
        {...props}
      >
        {null}
      </FlagsProvider>
    );

    return { manager, view };
  }

  it('listens to React Native AppState without an appState prop', () => {
    renderProvider();

    expect(AppState.addEventListener).toHaveBeenCalledWith('change', expect.any(Function));
    expect(appStateListenerCount()).toBe(1);
  });

  it('refreshes the rules when the app comes to the foreground', async () => {
    const { manager } = renderProvider();

    await act(async () => {
      emitAppState('background');
    });
    expect(manager.refreshRules).not.toHaveBeenCalled();

    await act(async () => {
      emitAppState('active');
    });
    expect(manager.refreshRules).toHaveBeenCalledTimes(1);
  });

  it('ignores the inactive and background states', async () => {
    const { manager } = renderProvider();

    await act(async () => {
      emitAppState('inactive');
      emitAppState('background');
    });

    expect(manager.refreshRules).not.toHaveBeenCalled();
  });

  it('keeps minForegroundRefreshIntervalMs between two foreground refreshes', async () => {
    vi.useFakeTimers();
    const { manager } = renderProvider({ minForegroundRefreshIntervalMs: 30_000 });

    await act(async () => {
      emitAppState('active');
      emitAppState('active');
    });
    expect(manager.refreshRules).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(30_001);
      emitAppState('active');
    });
    expect(manager.refreshRules).toHaveBeenCalledTimes(2);
  });

  it('stops listening when the provider unmounts', () => {
    const { view } = renderProvider();
    expect(appStateListenerCount()).toBe(1);

    view.unmount();

    expect(appStateListenerCount()).toBe(0);
  });

  it('does not listen when refreshOnForeground is false', () => {
    renderProvider({ refreshOnForeground: false });

    expect(AppState.addEventListener).not.toHaveBeenCalled();
  });

  it('prefers an appState prop over React Native AppState', () => {
    const appState = { addEventListener: vi.fn(() => ({ remove: vi.fn() })) };

    renderProvider({ appState });

    expect(appState.addEventListener).toHaveBeenCalledTimes(1);
    expect(AppState.addEventListener).not.toHaveBeenCalled();
  });
});
