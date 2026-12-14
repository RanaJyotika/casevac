/**
 * My Account: what the signed-in medic may change themselves.
 *
 *   Name and phone  — saved on this tablet (services/account/profile.ts)
 *   My doctors      — offered in every "Treating doctor" dropdown
 *   Password        — changed by the base server only. The tablet's saved
 *                     copy is never changed on its own: the next online
 *                     sign-in would be refused and lock the medic out.
 *
 * User ID, rank, role, unit and station are read only: the admin sets them.
 */
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { APP_BRAND } from '../brand';
import {
  AppHeader,
  FormField,
  Icon,
  Notice,
  PrimaryButton,
  SecondaryButton,
} from '../components';
import { KeyboardAwareScrollView } from '../components/KeyboardAwareScrollView';
import {
  checkDoctorName,
  DOCTOR_NAME_MAX,
  getDoctorListStore,
} from '../services/account/doctorList';
import {
  checkPersonName,
  checkPhone,
  getProfileEditStore,
  PERSON_NAME_MAX,
} from '../services/account/profile';
import {
  changePassword,
  checkNewPassword,
  type PasswordChangeResult,
  type PasswordErrors,
} from '../services/auth/changePassword';
import { colors, layout, radius, spacing, typography } from '../theme/tokens';
import type { Clinician } from '../types';

interface AccountScreenProps {
  clinician: Clinician;
  onBack: () => void;
  /** Name or phone saved: the rest of the app shows the new details. */
  onChanged: (clinician: Clinician) => void;
  onLogOut: () => void;
}

function Fact({ label, value }: { label: string; value?: string }) {
  return (
    <View style={styles.fact} accessible>
      <Text style={styles.meta}>{label}</Text>
      <Text style={styles.factValue}>{value || 'Not recorded'}</Text>
    </View>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle} accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  );
}

export function AccountScreen({
  clinician,
  onBack,
  onChanged,
  onLogOut,
}: AccountScreenProps) {
  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <AppHeader
        eyebrow={`${APP_BRAND} · ACCOUNT`}
        title="My Account"
        onBack={onBack}
      />
      <KeyboardAwareScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {clinician.signInMode === 'emergency' ? (
          <Notice
            tone="warning"
            title="Emergency access"
            message="You are not signed in, so there is no account to change. Log out and sign in with your user ID."
          />
        ) : (
          <>
            <Section title="Issued by the admin">
              <View style={styles.facts}>
                <Fact label="User ID" value={clinician.id} />
                <Fact label="Rank" value={clinician.rank} />
                <Fact label="Role" value={clinician.roleLabel ?? 'Medic'} />
                <Fact label="Unit" value={clinician.unit} />
                <Fact label="Station" value={clinician.station} />
              </View>
              <Text style={styles.meta}>
                Only the admin can change these. Ask your unit registrar.
              </Text>
            </Section>
            <Details clinician={clinician} onChanged={onChanged} />
            <Doctors userId={clinician.id} />
            <Password clinician={clinician} />
          </>
        )}
        <SecondaryButton
          title="Log out"
          icon={<Icon name="logOut" size={20} color={colors.primary} />}
          onPress={onLogOut}
        />
      </KeyboardAwareScrollView>
    </SafeAreaView>
  );
}

/* ---------------------------- Name and phone ---------------------------- */

function Details({
  clinician,
  onChanged,
}: {
  clinician: Clinician;
  onChanged: (clinician: Clinician) => void;
}) {
  const [name, setName] = useState(clinician.displayName);
  const [phone, setPhone] = useState(clinician.phone ?? '');
  const [errors, setErrors] = useState<{ name?: string; phone?: string }>({});
  const [saved, setSaved] = useState(false);
  const changed =
    name.trim() !== clinician.displayName ||
    phone.trim() !== (clinician.phone ?? '');

  const save = async () => {
    const found = {
      name: checkPersonName(name) ?? undefined,
      phone: phone.trim() ? checkPhone(phone) ?? undefined : undefined,
    };
    setErrors(found);
    if (found.name || found.phone) {
      return;
    }
    try {
      const next = await getProfileEditStore().save(clinician, { name, phone });
      onChanged(next);
      setName(next.displayName);
      setSaved(true);
    } catch {
      setErrors({ name: 'Could not be saved on this tablet. Try again.' });
    }
  };

  return (
    <Section title="My details">
      <FormField
        label="Full name"
        required
        value={name}
        onChangeText={v => {
          setName(v);
          setSaved(false);
        }}
        autoCapitalize="words"
        autoCorrect={false}
        maxLength={PERSON_NAME_MAX}
        error={errors.name}
      />
      <FormField
        label="Phone number"
        value={phone}
        onChangeText={v => {
          setPhone(v);
          setSaved(false);
        }}
        placeholder="e.g. +91 98765 43210"
        keyboardType="phone-pad"
        maxLength={24}
        error={errors.phone}
      />
      <Text
        style={saved ? styles.success : styles.meta}
        accessibilityLiveRegion="polite"
      >
        {saved
          ? 'Saved on this tablet.'
          : 'Changes are kept on this tablet. They do not reach the admin dashboard yet.'}
      </Text>
      <PrimaryButton title="Save details" onPress={save} disabled={!changed} />
    </Section>
  );
}

/* ------------------------------ My doctors ------------------------------ */

function Doctors({ userId }: { userId: string }) {
  const [names, setNames] = useState<string[]>([]);
  const [newName, setNewName] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    getDoctorListStore()
      .list(userId)
      .then(list => !cancelled && setNames(list))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const add = async () => {
    const check = checkDoctorName(newName, names);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    try {
      setNames(await getDoctorListStore().add(userId, check.name));
      setNewName('');
      setError(undefined);
    } catch {
      setError('The doctor could not be saved on this tablet. Try again.');
    }
  };

  const remove = async (name: string) => {
    try {
      setNames(await getDoctorListStore().remove(userId, name));
    } catch {
      setError('The doctor could not be removed. Try again.');
    }
  };

  return (
    <Section title="My doctors">
      <Text style={styles.meta}>
        Offered as “Treating doctor” when you fill in a patient. Removing a
        doctor does not change records already saved.
      </Text>
      {names.length === 0 ? (
        <Text style={styles.body}>No doctors added yet.</Text>
      ) : (
        <View>
          {names.map(name => (
            <View key={name} style={styles.doctor}>
              <Text style={[styles.body, styles.flex]}>{name}</Text>
              <Pressable
                onPress={() => remove(name)}
                accessibilityRole="button"
                accessibilityLabel={`Remove ${name}`}
                style={({ pressed }) => [
                  styles.remove,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.removeText}>Remove</Text>
              </Pressable>
            </View>
          ))}
        </View>
      )}
      <FormField
        label="Doctor’s name"
        value={newName}
        onChangeText={v => {
          setNewName(v);
          setError(undefined);
        }}
        placeholder="Rank and name, e.g. Maj Meera Iyer"
        autoCapitalize="words"
        autoCorrect={false}
        maxLength={DOCTOR_NAME_MAX}
        error={error}
      />
      <SecondaryButton
        title="Add doctor"
        icon={<Icon name="plus" size={20} color={colors.primary} />}
        onPress={add}
      />
    </Section>
  );
}

/* ------------------------------- Password ------------------------------- */

function notChangedReason(
  result: Exclude<PasswordChangeResult, { kind: 'ok' }>,
): string {
  switch (result.kind) {
    case 'rejected':
      return result.message;
    case 'unreachable':
      return 'The base server cannot be reached. Try again at base camp. Your current password still works.';
    case 'unsupported':
      return 'The base server does not offer this yet. Ask your unit registrar to reset it. Your current password still works.';
  }
}

function Password({ clinician }: { clinician: Clinician }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [errors, setErrors] = useState<PasswordErrors>({});
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PasswordChangeResult | null>(null);

  if (clinician.isDemo) {
    return (
      <Section title="Password">
        <Text style={styles.body}>
          The password of a demo account cannot be changed.
        </Text>
      </Section>
    );
  }

  const submit = async () => {
    const found = checkNewPassword(current, next, again);
    setErrors(found);
    setResult(null);
    if (Object.keys(found).length) {
      return;
    }
    setBusy(true);
    try {
      const r = await changePassword(clinician, current, next);
      setResult(r);
      if (r.kind === 'ok') {
        setCurrent('');
        setNext('');
        setAgain('');
      }
    } finally {
      setBusy(false);
    }
  };

  const secret = {
    secureTextEntry: true,
    autoCapitalize: 'none',
    autoCorrect: false,
    editable: !busy,
  } as const;

  return (
    <Section title="Password">
      <Text style={styles.meta}>Needs a connection to the base server.</Text>
      <FormField
        {...secret}
        label="Current password"
        value={current}
        onChangeText={setCurrent}
        error={errors.current}
      />
      <FormField
        {...secret}
        label="New password"
        value={next}
        onChangeText={setNext}
        error={errors.next}
      />
      <FormField
        {...secret}
        label="Repeat new password"
        value={again}
        onChangeText={setAgain}
        error={errors.again}
      />
      {result?.kind === 'ok' ? (
        <Text style={styles.success} accessibilityLiveRegion="polite">
          Password changed. Use the new password from now on.
        </Text>
      ) : result ? (
        <Notice
          tone="error"
          title="Password not changed"
          message={notChangedReason(result)}
        />
      ) : null}
      <SecondaryButton
        title={busy ? 'Changing…' : 'Change password'}
        onPress={submit}
        disabled={busy}
      />
    </Section>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.background },
  scroll: { flex: 1, backgroundColor: '#F3F5F8' },
  content: {
    padding: spacing.lg,
    gap: spacing.lg,
    width: '100%',
    maxWidth: 900,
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
  facts: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  fact: { flexBasis: 160, flexGrow: 1, gap: 2 },
  factValue: {
    ...typography.label,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  meta: { ...typography.caption, color: colors.textSecondary },
  body: { ...typography.body, color: colors.textPrimary },
  success: { ...typography.label, color: colors.success },
  doctor: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.divider,
  },
  remove: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
  },
  removeText: { ...typography.label, color: colors.error },
  pressed: { opacity: 0.6 },
});
