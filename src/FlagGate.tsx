import type { JSX, PropsWithChildren } from 'react';
import { useGateFlag } from './hooks';

export interface FlagGateProps extends PropsWithChildren {
  flagKey: string;
  defaultValue?: boolean;
  invert?: boolean;
  loadingFallback?: React.ReactNode;
  disabledFallback?: React.ReactNode;
}

export function FlagGate({
  flagKey,
  defaultValue,
  invert = false,
  loadingFallback = null,
  disabledFallback = null,
  children,
}: FlagGateProps): JSX.Element | null {
  const { value, isLoading } = useGateFlag(flagKey, defaultValue);

  if (isLoading) {
    return loadingFallback ? <>{loadingFallback}</> : null;
  }

  const enabled = invert ? !value : value;
  if (!enabled) {
    return disabledFallback ? <>{disabledFallback}</> : null;
  }

  return <>{children}</>;
}
