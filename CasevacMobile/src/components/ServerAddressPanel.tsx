/**
 * Login screen panel: which dashboard server this tablet talks to.
 * A real tablet or phone needs the dashboard PC's network address
 * (shown on the dashboard's Settings page); the emulator default is
 * http://10.0.2.2:3000.
 */
import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { SERVER_URL } from '../config';
import {
  getServerUrl,
  resetServerUrl,
  setServerUrl,
} from '../services/connectivity/serverAddress';
import { colors, radius, spacing, typography } from '../theme/tokens';
import { FormField } from './FormField';
import { PrimaryButton } from './PrimaryButton';
import { SecondaryButton } from './SecondaryButton';

export function ServerAddressPanel({ onDone }: { onDone: () => void }) {
  const [value, setValue] = useState(getServerUrl());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    const url = await setServerUrl(value).catch(() => null);
    setSaving(false);
    if (!url) {
      setError('Enter the dashboard address, for example http://192.168.0.157:3000');
      return;
    }
    setError(null);
    setValue(url);
    onDone();
  };

  const useDefault = async () => {
    setValue(await resetServerUrl());
    setError(null);
    onDone();
  };

  return (
    <View style={styles.panel} accessibilityLabel="Dashboard server settings">
      <Text style={styles.title}>Dashboard server</Text>
      <Text style={styles.help}>
        On a real tablet or phone, enter the address shown on the dashboard’s
        Settings page (the PC running the dashboard, on the same Wi-Fi). The
        Android emulator uses {SERVER_URL}.
      </Text>
      <FormField
        label="Server address"
        value={value}
        onChangeText={text => {
          setValue(text);
          setError(null);
        }}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        placeholder="http://192.168.0.157:3000"
        error={error ?? undefined}
        onSubmitEditing={save}
        returnKeyType="done"
      />
      <View style={styles.actions}>
        <SecondaryButton
          title="Use emulator default"
          onPress={useDefault}
          style={styles.action}
        />
        <PrimaryButton
          title="Save"
          onPress={save}
          loading={saving}
          style={styles.action}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    alignSelf: 'stretch',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: '#FFFFFF',
  },
  title: {
    ...typography.sectionTitle,
    color: colors.textPrimary,
  },
  help: {
    ...typography.helper,
    color: colors.textMuted,
  },
  actions: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  action: {
    flex: 1,
  },
});
