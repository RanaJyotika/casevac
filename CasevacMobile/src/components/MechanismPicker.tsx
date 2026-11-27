/**
 * Mechanism of injury (MOI), grouped.
 *
 * Five group cards, collapsed to one line each so the form stays short; a
 * collapsed group still names what is ticked in it. "Unknown / Not Known"
 * stands apart: it cannot be combined with a known mechanism (see
 * toggleMechanismIn) and asks for what IS known instead of a guess.
 */
import React, { useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  MOI_GROUPS,
  MOI_OTHER,
  MOI_UNKNOWN,
  type Mechanism,
  type MoiGroupKey,
} from '../services/evacuation/assessment';
import { colors, radius, spacing, typography } from '../theme/tokens';
import { FormField } from './FormField';
import { Icon, type IconName } from './Icon';

const GROUP_ICON: Record<MoiGroupKey, IconName> = {
  blast: 'zap',
  penetrating: 'crosshair',
  impact: 'truck',
  exposure: 'flame',
  other: 'moreHorizontal',
};

interface MechanismPickerProps {
  selected: readonly Mechanism[];
  onToggle: (option: Mechanism) => void;
  /** Description for "Other Mechanism". */
  other: string;
  onOtherChange: (text: string) => void;
  otherError?: string;
  /** What is known when the mechanism is Unknown. */
  unknownDetails: string;
  onUnknownDetailsChange: (text: string) => void;
}

function Box({ checked }: { checked: boolean }) {
  return (
    <View style={[styles.box, checked && styles.boxOn]}>
      {checked ? <Icon name="check" size={16} color={colors.onPrimary} /> : null}
    </View>
  );
}

export function MechanismPicker({
  selected,
  onToggle,
  other,
  onOtherChange,
  otherError,
  unknownDetails,
  onUnknownDetailsChange,
}: MechanismPickerProps) {
  const { width } = useWindowDimensions();
  const twoColumns = width >= 700;
  const [open, setOpen] = useState<Partial<Record<MoiGroupKey, boolean>>>({});
  const unknown = selected.includes(MOI_UNKNOWN);
  const count = selected.length;
  const cell = twoColumns ? styles.cellHalf : undefined;

  return (
    <View style={styles.root}>
      <View style={styles.head}>
        <View style={styles.flex}>
          <Text style={styles.label}>3. Mechanism of injury (MOI)</Text>
          <Text style={styles.hint}>Open a group and tick all that apply.</Text>
        </View>
        {count ? (
          <View style={styles.countPill}>
            <Text style={styles.countText}>{count} selected</Text>
          </View>
        ) : null}
      </View>

      <View style={styles.grid}>
        {MOI_GROUPS.map(group => {
          const picked = group.options.filter(o => selected.includes(o));
          const isOpen =
            Boolean(open[group.key]) ||
            (group.key === 'other' && Boolean(otherError));
          return (
            <View
              key={group.key}
              style={[styles.card, cell, picked.length > 0 && styles.cardOn]}
            >
              <Pressable
                onPress={() =>
                  setOpen(prev => ({ ...prev, [group.key]: !isOpen }))
                }
                accessibilityRole="button"
                accessibilityLabel={`${group.title}${
                  picked.length ? `, ${picked.length} selected` : ''
                }`}
                accessibilityState={{ expanded: isOpen }}
                style={({ pressed }) => [
                  styles.cardHead,
                  pressed && styles.pressed,
                ]}
              >
                <Icon
                  name={GROUP_ICON[group.key]}
                  size={20}
                  color={picked.length ? colors.primary : colors.textSecondary}
                />
                <View style={styles.flex}>
                  <Text style={styles.cardTitle}>{group.title}</Text>
                  {!isOpen && picked.length ? (
                    <Text style={styles.cardPicked} numberOfLines={2}>
                      {picked
                        .map(o =>
                          o === MOI_OTHER && other.trim() ? other.trim() : o,
                        )
                        .join(', ')}
                    </Text>
                  ) : null}
                </View>
                {picked.length ? (
                  <View style={styles.groupCount}>
                    <Text style={styles.groupCountText}>{picked.length}</Text>
                  </View>
                ) : null}
                <View style={isOpen ? styles.chevronUp : undefined}>
                  <Icon
                    name="chevronDown"
                    size={20}
                    color={colors.textSecondary}
                  />
                </View>
              </Pressable>

              {isOpen ? (
                <View style={styles.options}>
                  {group.options.map(option => {
                    const checked = selected.includes(option);
                    return (
                      <Pressable
                        key={option}
                        onPress={() => onToggle(option)}
                        accessibilityRole="checkbox"
                        accessibilityLabel={option}
                        accessibilityState={{ checked }}
                        style={({ pressed }) => [
                          styles.option,
                          pressed && styles.pressed,
                        ]}
                      >
                        <Box checked={checked} />
                        <Text
                          style={[
                            styles.optionText,
                            checked && styles.optionTextOn,
                          ]}
                        >
                          {option}
                        </Text>
                      </Pressable>
                    );
                  })}
                  {group.key === 'other' && selected.includes(MOI_OTHER) ? (
                    <FormField
                      label="Describe the mechanism"
                      value={other}
                      onChangeText={onOtherChange}
                      maxLength={120}
                      error={otherError}
                    />
                  ) : null}
                </View>
              ) : null}
            </View>
          );
        })}

        {/* Unknown: stands apart from the groups. */}
        <View style={[styles.card, cell, unknown && styles.cardOn]}>
          <Pressable
            onPress={() => onToggle(MOI_UNKNOWN)}
            accessibilityRole="checkbox"
            accessibilityLabel={MOI_UNKNOWN}
            accessibilityHint="Clears any mechanism already ticked"
            accessibilityState={{ checked: unknown }}
            style={({ pressed }) => [styles.cardHead, pressed && styles.pressed]}
          >
            <Box checked={unknown} />
            <View style={styles.flex}>
              <Text style={styles.cardTitle}>{MOI_UNKNOWN}</Text>
              <Text style={styles.hint}>
                Use when the mechanism cannot be established.
              </Text>
            </View>
          </Pressable>
          {unknown ? (
            <View style={styles.options}>
              <FormField
                label="What is known (optional)"
                helper="Only what was seen or reported. Do not guess the cause."
                value={unknownDetails}
                onChangeText={onUnknownDetailsChange}
                placeholder="e.g. Found unconscious near a vehicle, no witnesses"
                multiline
                maxLength={300}
              />
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: spacing.md },
  flex: { flex: 1, minWidth: 0 },
  pressed: { backgroundColor: colors.surface },

  head: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  label: { ...typography.label, color: colors.textPrimary },
  hint: { ...typography.helper, color: colors.textSecondary },
  countPill: {
    paddingHorizontal: spacing.md,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.primarySurface,
  },
  countText: { ...typography.caption, fontWeight: '700', color: colors.primary },

  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    gap: spacing.md,
  },
  cellHalf: { flexBasis: '45%', flexGrow: 1 },
  card: {
    width: '100%',
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.background,
    overflow: 'hidden',
  },
  cardOn: { borderColor: colors.primary },
  cardHead: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  cardTitle: { ...typography.label, fontWeight: '700', color: colors.textPrimary },
  cardPicked: { ...typography.caption, color: colors.primary },
  groupCount: {
    minWidth: 24,
    height: 24,
    paddingHorizontal: 6,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
  },
  groupCountText: {
    ...typography.caption,
    fontWeight: '700',
    color: colors.onPrimary,
  },
  chevronUp: { transform: [{ rotate: '180deg' }] },

  options: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.divider,
    paddingTop: spacing.xs,
    gap: spacing.xs,
  },
  option: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.xs,
    borderRadius: radius.md,
  },
  box: {
    width: 24,
    height: 24,
    borderRadius: 5,
    borderWidth: 2,
    borderColor: colors.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
  },
  boxOn: { borderColor: colors.primary, backgroundColor: colors.primary },
  optionText: { ...typography.body, flex: 1, color: colors.textPrimary },
  optionTextOn: { fontWeight: '700' },
});
