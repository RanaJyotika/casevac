/**
 * Request an account (from the login screen). Asks the admin for an account;
 * it does not create one and gives no access. The admin approves it and
 * issues the user ID and password.
 */
import React, { useEffect, useState } from 'react';
import { BackHandler, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { APP_BRAND } from '../brand';
import { AppHeader, FormField, Notice, PrimaryButton } from '../components';
import { KeyboardAwareScrollView } from '../components/KeyboardAwareScrollView';
import {
  EMPTY_REQUEST,
  getAccountRequestStore,
  ROLE_LABEL,
  validateAccountRequest,
  type AccountRequest,
  type AccountRequestInput,
  type RequestedRole,
  type RequestErrors,
} from '../services/account/accountRequests';
import { LOGIN_STATIONS } from '../services/auth/station';
import { colors, layout, radius, spacing, typography } from '../theme/tokens';
import { formatDateTime } from '../utils/format';

const ROLES = (Object.keys(ROLE_LABEL) as RequestedRole[]).map(value => ({
  value,
  label: ROLE_LABEL[value],
}));

function Choice<T extends string>({
  label,
  options,
  value,
  error,
  onChange,
}: {
  label: string;
  options: readonly { value: T; label: string; meaning?: string }[];
  value: T | null;
  error?: string;
  onChange: (value: T) => void;
}) {
  return (
    <View style={styles.choice}>
      <Text style={styles.label}>
        {label}
        <Text style={styles.error}> *</Text>
      </Text>
      <View
        style={styles.options}
        accessibilityRole="radiogroup"
        accessibilityLabel={label}
      >
        {options.map(o => {
          const selected = o.value === value;
          return (
            <Pressable
              key={o.value}
              onPress={() => onChange(o.value)}
              accessibilityRole="radio"
              accessibilityLabel={o.label}
              accessibilityState={{ selected, checked: selected }}
              style={[styles.option, selected && styles.optionOn]}
            >
              <Text style={[styles.label, selected && styles.optionTextOn]}>
                {o.label}
              </Text>
              {o.meaning ? <Text style={styles.meta}>{o.meaning}</Text> : null}
            </Pressable>
          );
        })}
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

export function RequestAccountScreen({ onBack }: { onBack: () => void }) {
  const [input, setInput] = useState<AccountRequestInput>(EMPTY_REQUEST);
  const [errors, setErrors] = useState<RequestErrors>({});
  const [waiting, setWaiting] = useState<AccountRequest[]>([]);
  const [outcome, setOutcome] = useState<'saved' | 'failed' | null>(null);

  useEffect(() => {
    let cancelled = false;
    getAccountRequestStore()
      .list()
      .then(list => !cancelled && setWaiting(list))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onBack();
      return true;
    });
    return () => sub.remove();
  }, [onBack]);

  const set = <K extends keyof AccountRequestInput>(
    key: K,
    value: AccountRequestInput[K],
  ) => {
    setInput(prev => ({ ...prev, [key]: value }));
    setErrors(prev => ({ ...prev, [key]: undefined }));
    setOutcome(null);
  };

  const submit = async () => {
    const result = validateAccountRequest(input);
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    try {
      setWaiting(await getAccountRequestStore().add(result.value));
      setInput(EMPTY_REQUEST);
      setErrors({});
      setOutcome('saved');
    } catch {
      setOutcome('failed');
    }
  };

  const cancelRequest = async (id: string) => {
    try {
      setWaiting(await getAccountRequestStore().remove(id));
      setOutcome(null);
    } catch {
      setOutcome('failed');
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <AppHeader
        eyebrow={`${APP_BRAND} · ACCOUNT`}
        title="Request an Account"
        onBack={onBack}
      />
      <KeyboardAwareScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <Notice
          tone="warning"
          title="The admin approves every account"
          message="Your unit registrar gives you a user ID and password after approval. The request is kept on this tablet and is not sent to the admin automatically yet, so tell your registrar about it. If a casualty needs care now, go back and use Emergency Record."
        />

        <View style={styles.card}>
          <FormField
            label="Full name"
            required
            value={input.fullName}
            onChangeText={v => set('fullName', v)}
            autoCapitalize="words"
            autoCorrect={false}
            maxLength={100}
            error={errors.fullName}
          />
          <FormField
            label="Rank"
            required
            value={input.rank}
            onChangeText={v => set('rank', v)}
            autoCapitalize="words"
            maxLength={40}
            error={errors.rank}
          />
          <FormField
            label="Phone number"
            required
            value={input.phone}
            onChangeText={v => set('phone', v)}
            keyboardType="phone-pad"
            maxLength={24}
            error={errors.phone}
          />
          <FormField
            label="Unit"
            required
            value={input.unit}
            onChangeText={v => set('unit', v)}
            autoCapitalize="words"
            maxLength={80}
            error={errors.unit}
          />
          <Choice
            label="Role"
            options={ROLES}
            value={input.role}
            error={errors.role}
            onChange={v => set('role', v)}
          />
          <Choice
            label="Station"
            options={LOGIN_STATIONS}
            value={input.station}
            error={errors.station}
            onChange={v => set('station', v)}
          />
          {outcome === 'saved' ? (
            <Text style={styles.success} accessibilityLiveRegion="polite">
              Request saved on this tablet. Tell your unit registrar.
            </Text>
          ) : outcome === 'failed' ? (
            <Text style={styles.error} accessibilityLiveRegion="polite">
              This could not be saved on the tablet. Try again.
            </Text>
          ) : null}
          <PrimaryButton title="Save request" onPress={submit} />
        </View>

        {waiting.length ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle} accessibilityRole="header">
              Requests on this tablet
            </Text>
            {waiting.map(r => (
              <View key={r.id} style={styles.row}>
                <View style={styles.flex}>
                  <Text style={styles.label}>
                    {`${r.rank} ${r.fullName} · ${ROLE_LABEL[r.role]}`}
                  </Text>
                  <Text style={styles.meta}>
                    {`${formatDateTime(r.requestedAt)} · Not sent yet`}
                  </Text>
                </View>
                <Pressable
                  onPress={() => cancelRequest(r.id)}
                  accessibilityRole="button"
                  accessibilityLabel={`Cancel request for ${r.fullName}`}
                  style={styles.cancel}
                >
                  <Text style={styles.cancelText}>Cancel</Text>
                </Pressable>
              </View>
            ))}
          </View>
        ) : null}
      </KeyboardAwareScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.background },
  scroll: { flex: 1, backgroundColor: '#F3F5F8' },
  content: {
    padding: spacing.lg,
    gap: spacing.lg,
    width: '100%',
    maxWidth: 800,
    alignSelf: 'center',
  },
  flex: { flex: 1, minWidth: 0 },
  card: {
    gap: spacing.md,
    padding: spacing.lg,
    borderRadius: radius.lg + 4,
    borderWidth: layout.borderWidth,
    borderColor: colors.divider,
    backgroundColor: colors.background,
  },
  cardTitle: {
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  label: { ...typography.label, color: colors.textPrimary },
  meta: { ...typography.caption, color: colors.textSecondary },
  error: { ...typography.helper, color: colors.error },
  success: { ...typography.label, color: colors.success },
  choice: { gap: 6 },
  options: { flexDirection: 'row', gap: spacing.md },
  option: {
    flex: 1,
    minHeight: 52,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.background,
  },
  optionOn: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySurface,
  },
  optionTextOn: { fontWeight: '700', color: colors.primary },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.divider,
    paddingTop: spacing.sm,
  },
  cancel: {
    minHeight: 48,
    minWidth: 64,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelText: { ...typography.label, color: colors.error },
});
