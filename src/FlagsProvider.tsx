import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { ConfigurationError } from '@zenmanage/sdk';
import type { Context, DefaultsCollection, FlagManager, Zenmanage } from '@zenmanage/sdk';
import { FlagsContext } from './context';
import { createReactNativeClient } from './createClient';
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
 * the rules can't be loaded, so this is the only way to see the failure. `getLoadError()` is
 * new in `@zenmanage/sdk` 5.2.0; an older SDK in the peer range has none and reports nothing.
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

  // Re-fetches rules for `target`. A background refresh deliberately doesn't set `isLoading`:
  // hooks keep serving their last value while rules re-fetch, so gated UI doesn't unmount and
  // remount on every foreground or interval refresh. A successful refresh bumps `revision`,
  // which is what makes mounted hooks re-evaluate against the new rules.
  const refreshManager = useCallback(
    async (target: FlagManager): Promise<void> => {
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
        reportedErrorRef.current = resolvedError;
        onErrorRef.current?.(resolvedError);
        setState((current) => ({ ...current, error: resolvedError }));
        throw resolvedError;
      }

      // `refreshRules()` returned, but the SDK may still hold a failure: a refresh that a newer
      // load replaced returns without rules of its own. Treat that as the failure it is.
      const loadError = readLoadError(target);
      if (loadError) {
        reportError(loadError);
        setState((current) => ({
          ...current,
          error: loadError,
          revision: current.revision + 1,
        }));
        return;
      }

      reportedErrorRef.current = null;
      setState((current) => ({
        ...current,
        isReady: true,
        error: null,
        revision: current.revision + 1,
      }));
    },
    [reportError]
  );

  // Reads made after the preload (a hook's `single()`, or the first read with `preload={false}`)
  // load the rules too: lazily the first time, and again once `cacheTtl` has passed. A failed
  // load is reported as a refresh failure is: `error` is set and `onError` is called once, and
  // `isReady` is left as it was. A load that has since succeeded clears an error the SDK held,
  // and makes a provider whose preload failed ready again.
  const checkLoadError = useCallback(
    (target: FlagManager): void => {
      const loadError = readLoadError(target);

      if (loadError) {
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
    },
    [reportError]
  );

  const refresh = useCallback(async () => {
    await refreshManager(manager);
  }, [manager, refreshManager]);

  const identify = useCallback(
    async (nextContext: Context, options: IdentifyOptions = {}): Promise<void> => {
      setCurrentContext(nextContext);
      if (options.refresh ?? true) {
        await refreshManager(applyContextAndDefaults(resolvedClient, nextContext, stableDefaults));
      }
    },
    [resolvedClient, stableDefaults, refreshManager]
  );

  const clearIdentity = useCallback(
    async (options: IdentifyOptions = {}): Promise<void> => {
      setCurrentContext(undefined);
      if (options.refresh ?? true) {
        await refreshManager(applyContextAndDefaults(resolvedClient, undefined, stableDefaults));
      }
    },
    [resolvedClient, stableDefaults, refreshManager]
  );

  useEffect(() => {
    let isDisposed = false;

    async function prime(): Promise<void> {
      if (!preload) {
        setState((current) =>
          current.isReady && !current.isLoading && current.error === null
            ? current
            : { ...current, isLoading: false, isReady: true, error: null }
        );
        return;
      }

      setState((current) =>
        current.isLoading && !current.isReady && current.error === null
          ? current
          : { ...current, isLoading: true, isReady: false, error: null }
      );

      try {
        await manager.all();
        if (!isDisposed) {
          // `all()` doesn't reject when the rules can't be loaded: it serves the defaults and the
          // SDK keeps the failure. Loading still ends, and hooks read their defaults, but the
          // provider is not ready and carries the error, as for a preload that throws.
          const loadError = readLoadError(manager);
          if (loadError) {
            reportError(loadError);
            setState((current) => ({
              ...current,
              isLoading: false,
              isReady: false,
              error: loadError,
            }));
          } else {
            reportedErrorRef.current = null;
            setState((current) => ({ ...current, isLoading: false, isReady: true, error: null }));
          }
        }
      } catch (error) {
        if (!isDisposed) {
          const resolvedError = toError(error);
          reportError(resolvedError);
          setState((current) => ({
            ...current,
            isLoading: false,
            isReady: false,
            error: resolvedError,
          }));
        }
      }
    }

    void prime();

    return () => {
      isDisposed = true;
    };
  }, [manager, preload, reportError]);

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

        const now = Date.now();
        if (now - lastForegroundRefresh.current < minForegroundRefreshIntervalMs) {
          return;
        }

        lastForegroundRefresh.current = now;
        void refresh().catch(() => undefined);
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
  }, [appState, minForegroundRefreshIntervalMs, refresh, refreshOnForeground]);

  useEffect(() => {
    if (!backgroundRefreshIntervalMs || backgroundRefreshIntervalMs <= 0) {
      return;
    }

    const interval = setInterval(() => {
      void refresh().catch(() => undefined);
    }, backgroundRefreshIntervalMs);

    return () => {
      clearInterval(interval);
    };
  }, [backgroundRefreshIntervalMs, refresh]);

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
    ]
  );

  return <FlagsContext.Provider value={value}>{children}</FlagsContext.Provider>;
}
