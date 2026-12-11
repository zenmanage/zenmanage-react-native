import React, { type JSX } from 'react';
import { Text, View } from 'react-native';
import { DefaultsCollection } from '@zenmanage/sdk';
import { FlagGate, FlagsProvider, useFlag, useVariant } from '@zenmanage/react-native';

// Used by reads that name no default of their own.
const defaults = DefaultsCollection.fromObject({
  'new-homepage': true,
  'checkout-flow': 'one-page',
});

function DefaultsPanel(): JSX.Element {
  // No default here, so a missing flag gives the collection's 'one-page'.
  const { variant } = useVariant('checkout-flow');
  // `useFlag` always takes its own default, which wins over the collection.
  const { value: cartLimit } = useFlag('cart-item-limit', 10);

  return (
    <View>
      <Text>Checkout flow: {variant}</Text>
      <Text>Cart item limit: {cartLimit}</Text>
      <FlagGate flagKey="new-homepage" disabledFallback={<Text>Classic homepage</Text>}>
        <Text>New homepage</Text>
      </FlagGate>
    </View>
  );
}

export function DefaultsExample(): JSX.Element {
  return (
    <FlagsProvider
      environmentToken={process.env.ZENMANAGE_ENVIRONMENT_TOKEN || 'mob_placeholder'}
      defaults={defaults}
    >
      <View style={{ padding: 16 }}>
        <DefaultsPanel />
      </View>
    </FlagsProvider>
  );
}
