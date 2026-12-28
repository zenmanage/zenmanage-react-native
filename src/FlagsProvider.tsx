import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { ConfigurationError } from '@zenmanage/sdk';
import type { Context, DefaultsCollection, FlagManager, Zenmanage } from '@zenmanage/sdk';
import { FlagsContext } from './context';
import { createReactNativeClient } from './createClient';
import { RefreshGate, retryWaitMs } from './refreshGate';
import type { AppStateLike, FlagsProviderProps, IdentifyOptions } from './types';

interface ProviderState {
  isLoading: boolean;
  isReady: boolean;
  error: Error | null;
  revision: number;
}

/**
 * React Native's own `AppState`, for a provider that wasn't given an `appState`.
 *
 * It is a dynamic `import()` with a literal specifier on purpose. Metro bundles that and
 * resolves it in a real app, which a lookup through `new Function('return require')` can't:
 * Metro's `require` is module-scoped, so code made by `new Function` doesn't see it. A static
 * import would also work in Metro, but it would make this whole package fail to load in Node
 * (SSR, unit tests) even for an app that passes its own adapter. Here a failed import only
 * means there is no foreground refresh, and nothing throws.
 */
function loadDefaultAppState(): Promise<AppStateLike | undefined> {
  return import('react-native').then(
    (module) => module.AppState,
    () => undefined
  );
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * Why the SDK's last rules load failed, or `null`. `all()` and `single()` serve defaults when
 * the rules can't be loaded, so this is the only way to see the failure. A `client` that isn't
 * the SDK's own, such as a mock in an app's tests, may have no `getLoadError()`.
 */
function readLoadError(manager: FlagManager): Error | null {
  const read = (manager as Partial<Pick<FlagManager, 'getLoadError'>>).getLoadError;

  return typeof read === 'function' ? (read.call(manager) ?? null) : null;
}

function hasLoadError(manager: FlagManager): boolean {
  return typeof (manager as Partial<Pick<FlagManager, 'getLoadError'>>).getLoadError === 'function';
}

function describeContext(context: Context | undefined): string {
  return context === undefined ? '' : JSON.stringify(context);
}

function describeDefaults(defaults: DefaultsCollection | undefined): string {
  if (defaults === undefined) {
    return '';
  }

  return JSON.stringify(
    defaults
      .keys()
      .sort()
      .map((key) => [key, defaults.get(key)])
  );
}

function applyContextAndDefaults(
  client: Zenmanage,
  context: Context | undefined,
  defaults: DefaultsCollection | undefined
): FlagManager {
  let manager = client.flags();

  if (context) {
    manager = manager.withContext(context);
  }

  if (defaults) {
    manager = manager.withDefaults(defaults);
  }

  return manager;
}

export function FlagsProvider({
  client,
  environmentToken,
  apiEndpoint,
  cacheTtl,
  enableUsageReporting,
  context,
  defaults,
  preload = true,
  onError,
  cache,
  appState,
  refreshOnForeground = true,
  minForegroundRefreshIntervalMs = 30_000,
  backgroundRefreshIntervalMs,
  children,
}: FlagsProviderProps): ReactElement {
  const [currentContext, setCurrentContext] = useState<Context | undefined>(context);
  const [state, setState] = useState<ProviderState>(() => ({
    isLoading: preload,
    isReady: !preload,
    error: null,
    revision: 0,
  }));

  const lastForegroundRefresh = useRef<number>(0);

  // Callers routinely pass `onError` inline, which is a new function every render. Reading it
  // through a ref keeps it out of the dependencies below so it can't restart the preload.
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  // The SDK keeps the error of a failed load, the same object, until a later attempt replaces it
  // or a load succeeds. The provider can see it more than once (a re-render, a second preload,
  // a hook's read, a refresh), so it remembers the last failure it reported and doesn't report
  // that one again. A successful load forgets it, so a failure that reuses the same Error
  // instance after a success is reported as the new failure it is.
  const reportedErrorRef = useRef<Error | null>(null);
  const reportError = useCallback((error: Error): void => {
    if (reportedErrorRef.current === error) {
      return;
    }

    reportedErrorRef.current = error;
    onErrorRef.current?.(error);
  }, []);

  // `context` and `defaults` are often built inline (`context={Context.single('user', id)}`),
  // so compare them by content: a new-but-equal object must not replace the flag manager,
  // which would put every mounted hook back into its loading state on each parent render.
  const contextSignature = describeContext(context);
  const defaultsSignature = describeDefaults(defaults);
  /* eslint-disable react-hooks/exhaustive-deps */
  const stableContext = useMemo(() => context, [contextSignature]);
  const stableDefaults = useMemo(() => defaults, [defaultsSignature]);
  /* eslint-enable react-hooks/exhaustive-deps */

  useEffect(() => {
    setCurrentContext(stableContext);
  }, [stableContext]);

  const resolvedClient = useMemo(() => {
    if (client) {
      return client;
    }

    if (!environmentToken) {
      throw new ConfigurationError(
        'FlagsProvider requires either a client or an environmentToken.'
      );
    }

    return createReactNativeClient({
      environmentToken,
      apiEndpoint,
      cacheTtl,
      enableUsageReporting,
      cache,
    });
  }, [client, environmentToken, apiEndpoint, cacheTtl, enableUsageReporting, cache]);

  const manager = useMemo(() => {
    return applyContextAndDefaults(resolvedClient, currentContext, stableDefaults);
  }, [resolvedClient, currentContext, stableDefaults]);

  // Re-fetches rules for `target`, at once. A refresh deliberately doesn't set `isLoading`: hooks
  // keep serving their last value while rules re-fetch, so gated UI doesn't unmount and remount
  // on every foreground or interval refresh. A successful refresh bumps `revision`, which is
  // what makes mounted hooks re-evaluate against the new rules.
  const refreshManager = useCallback(
    (gate: RefreshGate, target: FlagManager): Promise<void> =>
      gate.run(async () => {
        const reportedBefore = reportedErrorRef.current;

        try {
          await target.refreshRules();
        } catch (error) {
          // Every failed attempt is reported, even when a custom API client or cache rethrows the
          // same Error instance: a refresh is an attempt of its own, not a second sight of an
          // earlier failure. The SDK keeps this error too, so later reads of it are deduplicated.
          // A value that isn't an Error is wrapped by the SDK, which keeps its wrapper. Use that
          // one, so the failure is the same object when it is seen again and isn't reported twice.
          const resolvedError =
            error instanceof Error ? error : (readLoadError(target) ?? toError(error));

          // Refreshes called while another load runs share one load in the SDK, so they all get
          // its error. If it was reported since this call started, another of them did that.
          const isShared =
            resolvedError === reportedErrorRef.current && resolvedError !== reportedBefore;
          if (!isShared) {
            gate.failed(resolvedError, true);
            reportedErrorRef.current = resolvedError;
            onErrorRef.current?.(resolvedError);
          }

          setState((current) => ({ ...current, error: resolvedError }));
          throw resolvedError;
        }

        gate.succeeded();
        reportedErrorRef.current = null;
        setState((current) => ({
          ...current,
          isReady: true,
          error: null,
          revision: current.revision + 1,
        }));
      }, true),
    []
  );

  // Every refresh except an explicit one goes through the gate, which keeps them from asking the
  // API again right after a failed load. The rules are shared by every copy of the client's
  // manager, so it doesn't matter which one refreshes, and a new context keeps the same gate.
  const waitMs = retryWaitMs(client ? undefined : cacheTtl);
  const gate = useMemo(
    () => new RefreshGate(waitMs, (self) => refreshManager(self, resolvedClient.flags())),
    [waitMs, resolvedClient, refreshManager]
  );

  useEffect(() => {
    gate.start();

    return () => {
      gate.stop();
    };
  }, [gate]);

  // Reads made after the preload (a hook's `single()`, or the first read with `preload={false}`)
  // load the rules too: lazily the first time, and again once `cacheTtl` has passed. A failed
  // load is reported as a refresh failure is: `error` is set and `onError` is called once, and
  // `isReady` is left as it was. A load that has since succeeded clears an error the SDK held,
  // and makes a provider whose preload failed ready again.
  const checkLoadError = useCallback(
    (target: FlagManager): void => {
      const loadError = readLoadError(target);

      if (loadError) {
        gate.failed(loadError);
        reportError(loadError);
        setState((current) =>
          current.error === loadError ? current : { ...current, error: loadError }
        );
        return;
      }

      if (!hasLoadError(target)) {
        return;
      }

      // A load that works clears the error and makes a provider whose preload failed ready again
      reportedErrorRef.current = null;
      setState((current) =>
        current.error === null ? current : { ...current, isReady: true, error: null }
      );

      // This read loaded the rules before a refresh that was put off could. That refresh isn't
      // needed any more, but the other mounted hooks still have to read the new rules.
      if (gate.loaded()) {
        setState((current) => ({ ...current, revision: current.revision + 1 }));
      }
    },
    [gate, reportError]
  );

  const trackRead = useCallback(
    (read: Promise<void>): void => {
      void gate.run(() => read);
    },
    [gate]
  );

  const refresh = useCallback(async () => {
    await refreshManager(gate, manager);
  }, [gate, manager, refreshManager]);

  // An explicit `{ refresh: true }` asks at once. The default refresh respects the wait after a
  // failed load: during it, it rejects with that failure, which `onError` already had.
  const changeContext = useCallback(
    async (nextContext: Context | undefined, options: IdentifyOptions): Promise<void> => {
      setCurrentContext(nextContext);

      if (options.refresh === undefined) {
        await gate.ask();
      } else if (options.refresh) {
        await refreshManager(gate, resolvedClient.flags());
      }
    },
    [gate, resolvedClient, refreshManager]
  );

  const identify = useCallback(
    (nextContext: Context, options: IdentifyOptions = {}) => changeContext(nextContext, options),
    [changeContext]
  );

  const clearIdentity = useCallback(
    (options: IdentifyOptions = {}) => changeContext(undefined, options),
    [changeContext]
  );

  useEffect(() => {
    let isDisposed = false;

    async function prime(): Promise<void> {
      if (!preload) {
        // A new context doesn't make up for a failed load, so its error stays
        const { error } = gate;
        setState((current) =>
          current.isReady && !current.isLoading && current.error === error
            ? current
            : { ...current, isLoading: false, isReady: true, error }
        );
        return;
      }

      // After a failed load the SDK still serves the rules it had, so a new context leaves the
      // provider ready, with its error. Without rules, or a failure, it starts over.
      const error = gate.hasRules ? gate.error : null;
      const isReady = error !== null;
      setState((current) =>
        current.isLoading && current.isReady === isReady && current.error === error
          ? current
          : { ...current, isLoading: true, isReady, error }
      );

      try {
        await manager.all();
        // `all()` doesn't reject when the rules can't be loaded: it serves the defaults and the
        // SDK keeps the failure. Loading still ends, and hooks read their defaults, but the
        // provider carries the error and is not ready, unless the SDK has rules from an earlier
        // load, as for a preload that throws.
        const loadError = readLoadError(manager);
        if (loadError) {
          gate.failed(loadError);
        } else {
          gate.loaded();
        }

        if (!isDisposed) {
          if (loadError) {
            reportError(loadError);
            setState((current) => ({
              ...current,
              isLoading: false,
              isReady: gate.hasRules,
              error: loadError,
            }));
          } else {
            reportedErrorRef.current = null;
            setState((current) => ({ ...current, isLoading: false, isReady: true, error: null }));
          }
        }
      } catch (error) {
        const resolvedError = toError(error);
        gate.failed(resolvedError);

        if (!isDisposed) {
          reportError(resolvedError);
          setState((current) => ({
            ...current,
            isLoading: false,
            isReady: gate.hasRules,
            error: resolvedError,
          }));
        }
      }
    }

    void gate.run(prime);

    return () => {
      isDisposed = true;
    };
  }, [gate, manager, preload, reportError]);

  useEffect(() => {
    if (!refreshOnForeground) {
      return;
    }

    let cancelled = false;
    let subscription: { remove(): void } | undefined;

    const subscribe = (runtimeAppState: AppStateLike): void => {
      subscription = runtimeAppState.addEventListener('change', (nextState: string) => {
        if (nextState !== 'active') {
          return;
        }

        // Before the throttle, which must not drop the refresh that has to follow the wait
        if (gate.putOff()) {
          return;
        }

        const now = Date.now();
        const sinceLast = now - lastForegroundRefresh.current;
        if (sinceLast >= 0 && sinceLast < minForegroundRefreshIntervalMs) {
          return;
        }

        lastForegroundRefresh.current = now;
        gate.trigger();
      });
    };

    if (appState) {
      subscribe(appState);
    } else {
      void loadDefaultAppState().then((runtimeAppState) => {
        // The provider can unmount, or this effect run again, before the import settles.
        if (!cancelled && runtimeAppState) {
          subscribe(runtimeAppState);
        }
      });
    }

    return () => {
      cancelled = true;
      subscription?.remove();
    };
  }, [appState, gate, minForegroundRefreshIntervalMs, refreshOnForeground]);

  useEffect(() => {
    if (!backgroundRefreshIntervalMs || backgroundRefreshIntervalMs <= 0) {
      return;
    }

    const interval = setInterval(() => {
      gate.trigger();
    }, backgroundRefreshIntervalMs);

    return () => {
      clearInterval(interval);
    };
  }, [backgroundRefreshIntervalMs, gate]);

  const value = useMemo(
    () => ({
      client: resolvedClient,
      manager,
      currentContext,
      defaults: stableDefaults,
      isReady: state.isReady,
      isLoading: state.isLoading,
      error: state.error,
      revision: state.revision,
      refresh,
      identify,
      clearIdentity,
      checkLoadError,
      trackRead,
    }),
    [
      resolvedClient,
      manager,
      currentContext,
      stableDefaults,
      state,
      refresh,
      identify,
      clearIdentity,
      checkLoadError,
      trackRead,
    ]
  );

  return <FlagsContext.Provider value={value}>{children}</FlagsContext.Provider>;
}
