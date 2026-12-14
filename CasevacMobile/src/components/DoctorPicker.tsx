/**
 * "Treating doctor" dropdown. Offers the doctors in the signed-in user's own
 * account list and the medical officers downloaded from the dashboard; a
 * doctor on neither can be added here and is kept in the account list.
 *
 * Starts empty and stays empty until someone chooses: who treats the casualty
 * is never assumed.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  checkDoctorName,
  doctorLabel,
  getDoctorListStore,
  type DoctorListStore,
  type TreatingDoctor,
} from '../services/account/doctorList';
import { getActiveIdentityDirectory } from '../services/identity/provisioningStore';
import type { IdentityDirectory } from '../services/identity/types';
import { colors, layout, radius, spacing, typography } from '../theme/tokens';
import { FormField } from './FormField';
import { Icon } from './Icon';
import { SecondaryButton } from './SecondaryButton';

const OFFICER_LIMIT = 100;

interface DoctorPickerProps {
  /** Whose account list to offer (the signed-in user). */
  userId: string;
  value: TreatingDoctor | null;
  onChange: (doctor: TreatingDoctor | null) => void;
  /** Injected in tests. */
  store?: DoctorListStore;
  directory?: IdentityDirectory;
}

export function DoctorPicker({
  userId,
  value,
  onChange,
  store,
  directory,
}: DoctorPickerProps) {
  const doctors = store ?? getDoctorListStore();
  const staff = useMemo(
    () => directory ?? getActiveIdentityDirectory(),
    [directory],
  );
  const [open, setOpen] = useState(false);
  const [mine, setMine] = useState<string[]>([]);
  const [officers, setOfficers] = useState<TreatingDoctor[]>([]);
  const [newName, setNewName] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    doctors
      .list(userId)
      .then(list => !cancelled && setMine(list))
      .catch(() => undefined);
    staff
      .listMedicalOfficers(OFFICER_LIMIT)
      .then(
        found =>
          !cancelled &&
          setOfficers(
            found.officers.map(o => ({
              name: [o.rank, o.fullName].filter(Boolean).join(' '),
              displayId: o.displayId,
              source: 'DIRECTORY' as const,
            })),
          ),
      )
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [doctors, staff, userId]);

  const choose = (doctor: TreatingDoctor | null) => {
    onChange(doctor);
    setOpen(false);
  };

  const add = async () => {
    const check = checkDoctorName(newName, mine);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    try {
      setMine(await doctors.add(userId, check.name));
    } catch {
      setError('The doctor could not be saved on this tablet. Try again.');
      return;
    }
    setNewName('');
    setError(undefined);
    choose({ name: check.name, displayId: null, source: 'ACCOUNT' });
  };

  const option = (doctor: TreatingDoctor) => {
    const label = doctorLabel(doctor);
    const selected = value !== null && doctorLabel(value) === label;
    return (
      <Pressable
        key={label}
        onPress={() => choose(doctor)}
        accessibilityRole="radio"
        accessibilityLabel={label}
        accessibilityState={{ selected }}
        style={({ pressed }) => [
          styles.option,
          selected && styles.optionOn,
          pressed && styles.pressed,
        ]}
      >
        <Text style={[styles.optionText, selected && styles.optionTextOn]}>
          {label}
        </Text>
        {selected ? (
          <Icon name="check" size={20} color={colors.primary} />
        ) : null}
      </Pressable>
    );
  };

  return (
    <View style={styles.container}>
      <Text style={styles.label}>Treating doctor</Text>
      <Pressable
        onPress={() => setOpen(o => !o)}
        accessibilityRole="button"
        accessibilityLabel="Treating doctor"
        accessibilityValue={{ text: value ? doctorLabel(value) : 'Not selected' }}
        accessibilityState={{ expanded: open }}
        style={[styles.field, open && styles.fieldOpen]}
      >
        <Text
          style={[styles.value, !value && styles.placeholder]}
          numberOfLines={1}
        >
          {value ? doctorLabel(value) : 'Select the treating doctor'}
        </Text>
        <Icon name="chevronDown" size={20} color={colors.textSecondary} />
      </Pressable>

      {open ? (
        <View style={styles.panel}>
          {value ? (
            <Pressable
              onPress={() => choose(null)}
              accessibilityRole="button"
              accessibilityLabel="Clear treating doctor"
              style={({ pressed }) => [
                styles.option,
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.optionText, styles.placeholder]}>
                Clear selection
              </Text>
            </Pressable>
          ) : null}
          <Text style={styles.group}>My doctors</Text>
          {mine.length ? (
            mine.map(name =>
              option({ name, displayId: null, source: 'ACCOUNT' }),
            )
          ) : (
            <Text style={styles.empty}>
              No doctors in your account yet. Add one below.
            </Text>
          )}
          {officers.length ? (
            <>
              <Text style={styles.group}>Medical officers on this tablet</Text>
              {officers.map(option)}
            </>
          ) : null}
          <View style={styles.add}>
            <FormField
              label="Add a doctor"
              value={newName}
              onChangeText={text => {
                setNewName(text);
                setError(undefined);
              }}
              placeholder="Rank and name, e.g. Maj Meera Iyer"
              autoCapitalize="words"
              autoCorrect={false}
              maxLength={100}
              error={error}
            />
            <SecondaryButton
              title="Add and select"
              icon={<Icon name="plus" size={20} color={colors.primary} />}
              onPress={add}
              accessibilityHint="Saves this doctor in your account and selects them"
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 6 },
  label: { ...typography.label, color: colors.textPrimary },
  field: {
    minHeight: layout.inputHeight,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radius.md,
    backgroundColor: colors.background,
  },
  fieldOpen: { borderColor: colors.primary },
  value: { ...typography.input, flex: 1, color: colors.textPrimary },
  placeholder: { color: colors.placeholder },
  panel: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: colors.background,
    overflow: 'hidden',
  },
  group: {
    ...typography.helper,
    fontWeight: '700',
    color: colors.textSecondary,
    paddingHorizontal: 14,
    paddingTop: spacing.md,
    paddingBottom: spacing.xs,
  },
  empty: {
    ...typography.caption,
    color: colors.textSecondary,
    paddingHorizontal: 14,
    paddingBottom: spacing.sm,
  },
  option: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
    borderBottomColor: colors.divider,
  },
  optionOn: { backgroundColor: colors.primarySurface },
  optionText: { ...typography.body, flex: 1, color: colors.textPrimary },
  optionTextOn: { fontWeight: '700', color: colors.primary },
  pressed: { backgroundColor: colors.surface },
  add: { gap: spacing.sm, padding: spacing.md },
});
