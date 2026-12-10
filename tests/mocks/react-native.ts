import { vi } from 'vitest';

// Stand-in for `react-native` in the unit tests (vitest.config.ts aliases it here). The real
// package is Flow source that Node can't load. `AppState` here records its listeners so a test
// can fire a state change, the way React Native does when the app comes to the foreground.
type Listener = (state: string) => void;

const listeners = new Set<Listener>();

export const AppState = {
  addEventListener: vi.fn((_type: 'change', listener: Listener) => {
    listeners.add(listener);
    return { remove: vi.fn(() => listeners.delete(listener)) };
  }),
};

export function emitAppState(state: string): void {
  [...listeners].forEach((listener) => listener(state));
}

export function appStateListenerCount(): number {
  return listeners.size;
}

export function resetAppState(): void {
  listeners.clear();
  AppState.addEventListener.mockClear();
}
