/**
 * Casualty History.
 *
 * Opens when a medic taps a row in Home → My Recent Records. Shows, for one
 * casualty, everything saved on this tablet:
 *
 *   1. Who — ID, name, rank, unit, blood group (directory or field
 *      registration; the record's label when neither is on this tablet).
 *   2. This evacuation — a timeline from the casualty assessment to the
 *      hand-over to the next team, each step with when / by whom / what.
 *      "View full report" opens every recorded field; an evacuation that is
 *      not handed over yet can be continued.
 *   3. All evacuations of this casualty — each opens its full report.
 *
 * The medic who recorded a step can correct it (Edit), and the one who made
 * the assessment can delete the record: that marks it entered in error with a
 * reason, keeps it on the tablet, and can be undone (Restore).
 *
 * Nothing is invented: steps not saved read "Pending", values not recorded
 * read "Not recorded".
 */
import React, { useEffect, useState } from 'react';
import {
  Alert,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { APP_BRAND } from '../brand';
import { KeyboardAwareScrollView } from '../components/KeyboardAwareScrollView';
import {
  AppHeader,
  FormField,
  Icon,
  Notice,
  PrimaryButton,
  SecondaryButton,
  StatusPill,
  TriagePill,
} from '../components';
import { canCorrect } from '../services/evacuation/audit';
import {
  deleteEvacuation,
  restoreEvacuation,
} from '../services/evacuation/editing';
import {
  loadCasualtyHistory,
  type CasualtyHistory,
  type CasualtyHistorySources,
  type JourneyStep,
  type JourneyStepKey,
} from '../services/patients/casualtyHistory';
import type { HistoryEntry } from '../services/patients/historyStore';
import { colors, layout, radius, spacing, typography } from '../theme/tokens';
import { formatDateTime } from '../utils/format';

/** The steps that are forms, so can be opened again and corrected. */
export type EditableStep = Exclude<JourneyStepKey, 'TRANSFER'>;

interface CasualtyHistoryScreenProps {
  casualtyId: string;
  /** Signed-in user: may correct what they recorded themselves. */
  userId: string;
  /** The evacuation tapped on Home (its assessment). */
  assessmentId?: string;
  patientKeys?: string[];
  onBack: () => void;
  /** Opens the read-only full report of one evacuation. */
  onOpenReport: (entry: HistoryEntry) => void;
  /** Reopens an evacuation that is not handed over yet at its next step. */
  onContinue?: (assessmentId: string) => void;
  /** Opens one saved step to correct it. */
  onEditStep: (assessmentId: string, step: EditableStep) => void;
  /** The evacuation was just marked deleted. */
  onDeleted: (assessmentId: string) => void;
  /** Injected in tests; default to this tablet's stores. */
  sources?: CasualtyHistorySources;
}

const NOT_RECORDED = 'Not recorded';

function Fact({ label, value }: { label: string; value: string | null }) {
  return (
    <View
      style={styles.fact}
      accessible
      accessibilityLabel={`${label}: ${value ?? NOT_RECORDED}`}
    >
      <Text style={styles.factLabel}>{label}</Text>
      <Text style={[styles.factValue, !value && styles.muted]}>
        {value ?? NOT_RECORDED}
      </Text>
    </View>
  );
}

function Step({
  step,
  last,
  onEdit,
}: {
  step: JourneyStep;
  last: boolean;
  onEdit?: () => void;
}) {
  const when = step.at ? formatDateTime(step.at) : null;
  const edited = step.edited
    ? `Corrected ${formatDateTime(step.edited.at)} by ${step.edited.by}`
    : null;
  return (
    <View style={styles.step}>
      <View style={styles.rail}>
        <View style={[styles.node, step.done ? styles.nodeDone : styles.nodeTodo]}>
          {step.done ? (
            <Icon name="check" size={16} color={colors.onPrimary} strokeWidth={3} />
          ) : null}
        </View>
        {!last ? (
          <View style={[styles.line, step.done && styles.lineDone]} />
        ) : null}
      </View>
      <View
        style={styles.stepBody}
        accessible
        accessibilityLabel={[
          step.title,
          step.done ? 'done' : 'pending',
          when,
          step.by ? `by ${step.by}` : null,
          step.detail,
          edited,
        ]
          .filter(Boolean)
          .join(', ')}
      >
        <View style={styles.stepHead}>
          <Text style={[styles.stepTitle, !step.done && styles.muted]}>
            {step.title}
          </Text>
          {step.triage ? <TriagePill category={step.triage} /> : null}
        </View>
        <Text style={styles.stepMeta}>
          {step.done
            ? [when, step.by ? `by ${step.by}` : null]
                .filter(Boolean)
                .join(' · ')
            : 'Pending'}
        </Text>
        {step.detail ? (
          <Text style={styles.stepDetail}>{step.detail}</Text>
        ) : null}
        {edited ? <Text style={styles.stepMeta}>{edited}</Text> : null}
      </View>
      {onEdit ? (
        <Pressable
          onPress={onEdit}
          accessibilityRole="button"
          accessibilityLabel={`Edit ${step.title}`}
          style={({ pressed }) => [styles.edit, pressed && styles.pressed]}
        >
          <Text style={styles.editText}>Edit</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Opened by "Delete record": asks for the reason before deleting. */
function DeletePanel({
  onDelete,
  onKeep,
}: {
  onDelete: (reason: string) => void;
  onKeep: () => void;
}) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  return (
    <View style={styles.deletePanel}>
      <Text style={styles.stepDetail}>
        The whole evacuation is marked “entered in error”. It leaves your lists
        and the counts but stays on this tablet, and you can restore it.
      </Text>
      <FormField
        label="Reason for deleting"
        required
        value={reason}
        onChangeText={text => {
          setReason(text);
          setError(undefined);
        }}
        placeholder="e.g. Recorded for the wrong casualty"
        maxLength={300}
        error={error}
      />
      <View style={styles.deleteActions}>
        <SecondaryButton
          title="Keep record"
          onPress={onKeep}
          style={[styles.flex, styles.centered]}
        />
        <Pressable
          onPress={() =>
            reason.trim()
              ? onDelete(reason.trim())
              : setError('Enter why this record is being deleted.')
          }
          accessibilityRole="button"
          accessibilityLabel="Confirm delete"
          style={({ pressed }) => [
            styles.delete,
            styles.flex,
            pressed && styles.pressed,
          ]}
        >
          <Text style={styles.deleteText}>Delete</Text>
        </Pressable>
      </View>
    </View>
  );
}

function EvacuationRow({
  entry,
  current,
  onPress,
}: {
  entry: HistoryEntry;
  current: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${entry.title}, ${formatDateTime(entry.at)}, by ${
        entry.recordedBy
      }${current ? ', this evacuation' : ''}`}
      accessibilityHint="Opens the full read-only report"
      style={({ pressed }) => [styles.evacRow, pressed && styles.pressed]}
    >
      <View style={styles.flex}>
        <View style={styles.stepHead}>
          <Text style={styles.evacTitle}>{entry.title}</Text>
          {current ? (
            <View style={styles.currentTag}>
              <Text style={styles.currentTagText}>This evacuation</Text>
            </View>
          ) : null}
        </View>
        <Text style={styles.stepMeta}>
          {formatDateTime(entry.at)} · by {entry.recordedBy}
        </Text>
        {entry.detail ? (
          <Text style={styles.stepDetail} numberOfLines={2}>
            {entry.detail}
          </Text>
        ) : null}
      </View>
      <Icon name="chevronRight" size={22} color={colors.textSecondary} />
    </Pressable>
  );
}

export function CasualtyHistoryScreen({
  casualtyId,
  userId,
  assessmentId,
  patientKeys,
  onBack,
  onOpenReport,
  onContinue,
  onEditStep,
  onDeleted,
  sources,
}: CasualtyHistoryScreenProps) {
  // undefined = loading, null = could not be read.
  const [data, setData] = useState<CasualtyHistory | null | undefined>(
    undefined,
  );
  const keysString = (patientKeys ?? []).join('|');
  /** Raised after delete / restore to read the record again. */
  const [version, setVersion] = useState(0);
  /** The reason for deleting is being asked. */
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadCasualtyHistory(
      {
        casualtyId,
        assessmentId,
        patientKeys: keysString ? keysString.split('|') : [],
      },
      sources,
    )
      .then(result => !cancelled && setData(result))
      .catch(() => !cancelled && setData(null));
    return () => {
      cancelled = true;
    };
  }, [casualtyId, assessmentId, keysString, sources, version]);

  const change = async (work: () => Promise<void>, after?: () => void) => {
    try {
      await work();
      setVersion(v => v + 1);
      after?.();
    } catch {
      Alert.alert(
        'Not saved',
        'The change could not be saved on this tablet. Nothing was changed. Try again.',
      );
    }
  };

  const identity = data?.identity;
  const current = data?.current ?? null;
  const currentEntry = current
    ? data?.evacuations.find(e => e.id === current.assessmentId)
    : undefined;

  const deleted = current?.enteredInError ?? null;
  const mayCorrect = (step: JourneyStep) =>
    !!current && canCorrect(userId, step.by, step.at, current.arrivedAt);
  const canEdit = (step: JourneyStep) =>
    !deleted && step.key !== 'TRANSFER' && step.done && mayCorrect(step);
  const ownsRecord = !!current && mayCorrect(current.steps[0]);
  const canDelete = ownsRecord && !deleted;
  const sent = current?.steps.find(s => s.key === 'TRANSFER' && s.done);

  const openCurrentReport = () => {
    if (!current) {
      return;
    }
    const first = current.steps[0];
    onOpenReport(
      currentEntry ?? {
        id: current.assessmentId,
        patientKeys: patientKeys ?? [casualtyId],
        at: first.at ?? new Date().toISOString(),
        title: 'Evacuation record',
        recordedBy: first.by ?? '',
      },
    );
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <AppHeader
        eyebrow={`${APP_BRAND} · CASUALTY HISTORY`}
        title={identity?.name ?? identity?.displayId ?? casualtyId}
        onBack={onBack}
        right={current ? <StatusPill stage={current.stage} /> : undefined}
      />
      <KeyboardAwareScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {data === undefined ? (
          <Text style={styles.stepMeta}>Loading…</Text>
        ) : data === null ? (
          <Notice
            tone="warning"
            title="History could not be loaded"
            message="The records on this tablet could not be read. Go back and try again."
          />
        ) : (
          <>
            {current && deleted ? (
              <View style={styles.actions}>
                <Notice
                  tone="error"
                  title="DELETED — ENTERED IN ERROR"
                  message={`Reason: ${deleted.reason}. Deleted ${formatDateTime(
                    deleted.at,
                  )} by ${deleted.by}. Do not use this record for care.`}
                />
                {ownsRecord ? (
                  <SecondaryButton
                    title="Restore record"
                    onPress={() =>
                      change(() =>
                        restoreEvacuation(current.assessmentId, userId),
                      )
                    }
                    accessibilityHint="Puts this evacuation back in the lists and counts"
                  />
                ) : null}
              </View>
            ) : null}

            {/* 1 — Who */}
            <View style={styles.card}>
              <Text style={styles.cardTitle} accessibilityRole="header">
                Casualty
              </Text>
              <View style={styles.facts}>
                <Fact label="Casualty ID" value={data.identity.displayId} />
                <Fact
                  label="Name"
                  value={data.identity.name ?? 'Unidentified casualty'}
                />
                <Fact label="Rank" value={data.identity.rank} />
                <Fact label="Unit" value={data.identity.unit} />
                <Fact label="Blood group" value={data.identity.blood} />
                {current ? (
                  <Fact label="Treating doctor" value={current.treatingDoctor} />
                ) : null}
                {current?.mechanisms.length ? (
                  <Fact
                    label="Type of injury"
                    value={current.mechanisms.join(', ')}
                  />
                ) : null}
              </View>
              {data.identity.source === 'RECORD' ? (
                <Text style={styles.stepMeta}>
                  Identity details are not on this tablet — showing what the
                  evacuation record says.
                </Text>
              ) : null}
            </View>

            {/* 2 — This evacuation, stage by stage */}
            {current ? (
              <View style={styles.card}>
                <View style={styles.stepHead}>
                  <Text style={[styles.cardTitle, styles.flex]} accessibilityRole="header">
                    This evacuation
                  </Text>
                  {current.triage ? (
                    <TriagePill category={current.triage} />
                  ) : null}
                </View>
                {sent && current.steps.some(canEdit) ? (
                  <Notice
                    tone="warning"
                    title="Already sent to the next team"
                    message="Their tablet has its own copy. Corrections made here do not change it, so tell them about any change."
                  />
                ) : null}
                <View>
                  {current.steps.map((s, i) => (
                    <Step
                      key={s.key}
                      step={s}
                      last={i === current.steps.length - 1}
                      onEdit={
                        canEdit(s)
                          ? () =>
                              onEditStep(
                                current.assessmentId,
                                s.key as EditableStep,
                              )
                          : undefined
                      }
                    />
                  ))}
                </View>
                <View style={styles.actionRow}>
                  <PrimaryButton
                    title="View full report"
                    onPress={openCurrentReport}
                    accessibilityHint="Opens every recorded field of this evacuation, read only"
                    style={styles.actionButton}
                  />
                  {current.stage !== 'HANDED_OVER' && onContinue && !deleted ? (
                    <SecondaryButton
                      title="Continue evacuation"
                      onPress={() => onContinue(current.assessmentId)}
                      accessibilityHint="Reopens this evacuation at its next unsaved step"
                      style={[styles.actionButton, styles.centered]}
                    />
                  ) : null}
                  {canDelete && !deleting ? (
                    <Pressable
                      onPress={() => setDeleting(true)}
                      accessibilityRole="button"
                      accessibilityLabel="Delete record"
                      accessibilityHint="Marks this evacuation as entered in error"
                      style={({ pressed }) => [
                        styles.delete,
                        styles.actionButton,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={styles.deleteText}>Delete record</Text>
                    </Pressable>
                  ) : null}
                </View>
                {canDelete && deleting ? (
                  <DeletePanel
                    onKeep={() => setDeleting(false)}
                    onDelete={reason =>
                      change(
                        () =>
                          deleteEvacuation(
                            current.assessmentId,
                            userId,
                            reason,
                          ),
                        () => {
                          setDeleting(false);
                          onDeleted(current.assessmentId);
                        },
                      )
                    }
                  />
                ) : null}
              </View>
            ) : (
              <Notice
                tone="warning"
                title="Evacuation record not on this tablet"
                message="Only the history summary below is stored here."
              />
            )}

            {/* 3 — Every evacuation of this casualty */}
            <View style={styles.card}>
              <Text style={styles.cardTitle} accessibilityRole="header">
                All evacuations ({data.evacuations.length})
              </Text>
              {data.evacuations.length === 0 ? (
                <Text style={styles.stepMeta}>
                  No previous record found on this tablet.
                </Text>
              ) : (
                data.evacuations.map((e, i) => (
                  <View key={e.id} style={i > 0 ? styles.rowLine : undefined}>
                    <EvacuationRow
                      entry={e}
                      current={e.id === current?.assessmentId}
                      onPress={() => onOpenReport(e)}
                    />
                  </View>
                ))
              )}
            </View>
          </>
        )}
        <Pressable
          onPress={onBack}
          accessibilityRole="button"
          accessibilityLabel="Go back"
          style={({ pressed }) => [styles.goBack, pressed && styles.pressed]}
        >
          <Text style={styles.goBackText}>Go back</Text>
        </Pressable>
      </KeyboardAwareScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.background },
  scroll: { flex: 1, backgroundColor: '#F3F5F8' },
  content: { padding: spacing.lg, gap: spacing.lg },
  flex: { flex: 1, minWidth: 0 },
  muted: { color: colors.textSecondary, fontWeight: '400' },
  pressed: { opacity: 0.6 },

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
  fact: { flexBasis: 180, flexGrow: 1, gap: 2 },
  factLabel: { ...typography.caption, color: colors.textSecondary },
  factValue: { ...typography.label, fontWeight: '700', color: colors.textPrimary },

  step: { flexDirection: 'row', gap: spacing.md },
  rail: { width: 28, alignItems: 'center' },
  node: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  nodeDone: { backgroundColor: colors.primary },
  nodeTodo: {
    borderWidth: 2,
    borderColor: colors.borderStrong,
    backgroundColor: colors.background,
  },
  line: { flex: 1, width: 2, minHeight: 16, backgroundColor: colors.divider },
  lineDone: { backgroundColor: colors.primary },
  stepBody: { flex: 1, minWidth: 0, gap: 2, paddingBottom: spacing.lg },
  stepHead: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
  },
  stepTitle: { ...typography.label, fontWeight: '700', color: colors.textPrimary },
  stepMeta: { ...typography.caption, color: colors.textSecondary },
  stepDetail: { ...typography.body, color: colors.textPrimary },

  actions: { gap: spacing.sm },
  /** Side by side; wraps only when the screen is too narrow. */
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  actionButton: { flexGrow: 1, flexShrink: 1, flexBasis: 200 },
  centered: { justifyContent: 'center' },
  goBack: {
    alignSelf: 'center',
    minWidth: 180,
    minHeight: 48,
    paddingHorizontal: spacing.xl,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
    backgroundColor: '#0F1E3D', // the patient panel's navy
  },
  goBackText: { ...typography.label, fontWeight: '700', color: '#FFFFFF' },
  edit: {
    minWidth: 64,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.primary,
  },
  editText: { ...typography.label, fontWeight: '700', color: colors.primary },
  delete: {
    minHeight: layout.buttonHeight,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.error,
    backgroundColor: colors.background,
  },
  deleteText: { ...typography.button, color: colors.error },
  deletePanel: {
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.errorBorder,
    backgroundColor: colors.errorSurface,
  },
  deleteActions: { flexDirection: 'row', gap: spacing.md },

  rowLine: { borderTopWidth: 1, borderTopColor: colors.divider },
  evacRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
    minHeight: 56,
  },
  evacTitle: { ...typography.label, fontWeight: '700', color: colors.textPrimary },
  currentTag: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderStrong,
  },
  currentTagText: { ...typography.caption, fontWeight: '700', color: colors.textPrimary },
});
