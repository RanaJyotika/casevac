/**
 * CASEVAC — Digital Evacuation Program (medic app)
 *
 * @format
 */

import React, { useEffect } from 'react';
import { StatusBar } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { RootNavigator } from './src/navigation/RootNavigator';
import { loadServerUrl } from './src/services/connectivity/serverAddress';

function App() {
  // The dashboard address saved on this tablet (login screen → Server).
  useEffect(() => {
    loadServerUrl();
  }, []);
  return (
    <SafeAreaProvider>
      {/* Android draws edge-to-edge; screens fill the status-bar area with white. */}
      <StatusBar barStyle="dark-content" />
      <RootNavigator />
    </SafeAreaProvider>
  );
}

export default App;
