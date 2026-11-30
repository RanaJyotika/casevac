/**
 * Change password — a medic replaces the generated app password with one
 * they can remember. Online only: the base server checks the current password.
 * Reached from Home → the medic's name (top right) → Change password.
 */
import React, { useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { APP_BRAND } from '../brand';
import {
  AppHeader,
  EyeIcon,
  FormField,
  LockIcon,
  Notice,
  PrimaryButton,
  StatusBadge,
} from '../components';
import {
  changePassword,
  PASSWORD_RULES,
  type ChangePasswordResult,
} from '../services/auth/changePassword';
import type { AuthDeps } from '../services/auth/signIn';
import {
  SERVER_STATUS_LABEL,
  useServerStatus,
} from '../services/connectivity/useServerStatus';
import {
  colors,
  layout,
  radius,
  spacing,
  touchTarget,
  typography,
} from '../theme/tokens';
import type { Clinician } from '../types';

interface ChangePasswordScreenProps {
  clinician: Clinician;
  onBack: () => void;
  /** Injected in tests. */
  authDeps?: AuthDeps;
}

type FieldError = Extract<ChangePasswordResult, { ok: false }>;
type Field = 'current' | 'next' | 'confirm';

/** Eye button inside a password field: shows or hides what was typed. */
function ShowToggle({
  visible,
  onToggle,
  what,
}: {
  visible: boolean;
  onToggle: () => void;
  what: string;
}) {
  return (
    <Pressable
      onPress={onToggle}
      accessibilityRole="button"
      accessibilityLabel={visible ? `Hide ${what}` : `Show ${what}`}
      style={({ pressed }) => [styles.eyeButton, pressed && styles.eyeButtonPressed]}
    >
      <EyeIcon crossed={visible} />
    </Pressable>
  );
}

export function ChangePasswordScreen({ clinician, onBack, authDeps }: ChangePasswordScreenProps) {
  const serverStatus = useServerStatus();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<FieldError | null>(null);
  const [saving, setSaving] = useState(false);
  const [visible, setVisible] = useState<Record<Field, boolean>>({
    current: false,
    next: false,
    confirm: false,
  });
  const toggle = (field: Field) => setVisible(v => ({ ...v, [field]: !v[field] }));
  const online = serverStatus === 'online';

  const submit = async () => {
    setSaving(true);
    const result = await changePassword(clinician.id, current, next, confirm, authDeps);
    setSaving(false);
    if (!result.ok) {
      setError(result);
      return;
    }
    setError(null);
    setCurrent('');
    setNext('');
    setConfirm('');
    setVisible({ current: false, next: false, confirm: false });
    Alert.alert(
      'Password changed',
      'Use your new password from now on. On other tablets, sign in online once with the new password.',
      [{ text: 'OK', onPress: onBack }],
    );
  };

  const fieldError = (field: FieldError['field']) =>
    error && error.field === field ? error.message : undefined;

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <AppHeader
        eyebrow={APP_BRAND}
        title="Change password"
        onBack={onBack}
        right={
          <StatusBadge
            label={SERVER_STATUS_LABEL[serverStatus]}
            tone={online ? 'success' : 'neutral'}
          />
        }
      />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.form}>
          <Text style={styles.intro}>
            Signed in as {clinician.displayName || clinician.id} ({clinician.id}). Choose a
            password you can remember; nobody else, including the dashboard admin, can see it.
          </Text>
          {!online ? (
            <Notice
              tone="warning"
              title="Needs the base server"
              message="Changing your password works only while the status shows Online."
            />
          ) : null}
          <FormField
            label="Current password"
            value={current}
            onChangeText={t => {
              setCurrent(t);
              setError(null);
            }}
            secureTextEntry={!visible.current}
            trailing={
              <ShowToggle
                visible={visible.current}
                onToggle={() => toggle('current')}
                what="current password"
              />
            }
            autoCapitalize="none"
            autoCorrect={false}
            leading={<LockIcon />}
            error={fieldError('current')}
          />
          <FormField
            label="New password"
            value={next}
            onChangeText={t => {
              setNext(t);
              setError(null);
            }}
            secureTextEntry={!visible.next}
            trailing={
              <ShowToggle
                visible={visible.next}
                onToggle={() => toggle('next')}
                what="new password"
              />
            }
            autoCapitalize="none"
            autoCorrect={false}
            leading={<LockIcon />}
            helper={PASSWORD_RULES}
            error={fieldError('next')}
          />
          <FormField
            label="Confirm new password"
            value={confirm}
            onChangeText={t => {
              setConfirm(t);
              setError(null);
            }}
            secureTextEntry={!visible.confirm}
            trailing={
              <ShowToggle
                visible={visible.confirm}
                onToggle={() => toggle('confirm')}
                what="confirmed password"
              />
            }
            autoCapitalize="none"
            autoCorrect={false}
            leading={<LockIcon />}
            error={fieldError('confirm')}
            onSubmitEditing={submit}
            returnKeyType="done"
          />
          {error && !error.field ? (
            <Notice tone="error" title="Password not changed" message={error.message} />
          ) : null}
          <PrimaryButton
            title="Change password"
            onPress={submit}
            loading={saving}
            disabled={!online || !current || !next || !confirm}
          />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    padding: spacing.lg,
    alignItems: 'center',
  },
  form: {
    width: '100%',
    maxWidth: 520,
    gap: spacing.md,
  },
  eyeButton: {
    width: touchTarget,
    height: layout.inputHeight - 2,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.sm,
  },
  eyeButtonPressed: {
    backgroundColor: colors.surface,
  },
  intro: {
    ...typography.body,
    color: colors.textSecondary,
  },
});
