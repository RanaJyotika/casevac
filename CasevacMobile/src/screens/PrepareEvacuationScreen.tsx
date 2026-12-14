/**
 * M13B — Prepare Evacuation (client screen 9). The final step.
 *
 * Opens after Save & Continue on Handover Details (8). Sections:
 *   A Evacuation procedure — the next action for this casualty, for the
 *     unit the medic is logged in at: Continue at RAP · Evacuate to ADS ·
 *     Evacuate to FSC · Evacuate to MH / CH / BH (at an ADS: Continue at
 *     ADS · Evacuate to FSC · Evacuate to MH / CH / BH),
 *     with the "Selected action" (e.g. Prepare transfer to ADS). For
 *     MH / CH / BH: which hospital (optional) and a free-text note
 *   B Date & time of evacuation (of the decision, when continuing at RAP)
 *   C Assisted by medical officer (MO)? — Yes / No
 *   D Assisted by nursing assistant (NA)? — Yes / No
 *   E Patient condition during evacuation — triage colour, pre-filled with
 *     the latest triage recorded for this evacuation; optional notes
 *   F Mode of evacuation — Ambulance (ground) · Helicopter (air) ·
 *     Stretcher (manual / on-site), one choice; hidden when continuing at RAP
 * Save completes the evacuation record: it shows "Handed over" and is read
 * only from then on.
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { KeyboardAwareScrollView } from '../components/KeyboardAwareScrollView';
import { APP_BRAND } from '../brand';
import { useDraftState } from '../services/navigation/drafts';
import {
  SAVED_STEP_NOTICE,
  evacuationToForm,
  refreshEvacuationHistory,
  useSavedStep,
} from '../services/evacuation/editing';
import {
  AppHeader,
  EvacuationBadge,
  FormField,
  Icon,
  Notice,
  PrimaryButton,
  SecondaryButton,
  StatusBadge,
} from '../components';
import {
  ChoiceQuestion,
  FormSection,
  TriageCards,
  YES_NO,
} from '../components/formParts';
import { DateField, TimeField } from '../components/pickers';
import {
  getAssessmentStore,
  toDateValue,
  toTimeValue,
  type AssessmentStore,
} from '../services/evacuation/assessment';
import {
  HOSPITALS,
  MODES,
  asksHospital,
  procedureAction,
  proceduresFor,
  stayUnit,
  getEvacuationStore,
  validateEvacuation,
  type EvacuationErrors,
  type EvacuationForm,
  type EvacuationStore,
} from '../services/evacuation/evacuation';
import {
  getInterventionsStore,
  type InterventionsStore,
} from '../services/evacuation/interventions';
import { colors, layout, radius, spacing, typography } from '../theme/tokens';
import type { TriageCategory } from '../types';
import type { LoginStation } from '../services/auth/station';
import { patientLabel, type AssessmentPatient } from './AssessmentScreen';

interface PrepareEvacuationScreenProps {
  patient: AssessmentPatient;
  assessmentId: string;
  handoverId: string | null;
  recordedBy: string;
  /** Medical unit the medic is logged in at; sets the options offered. */
  station: LoginStation;
  onCancel: () => void;
  onSaved: () => void;
  /** Injected in tests; default to this tablet's stores. */
  store?: EvacuationStore;
  /** Keeps unsaved input across tab switches and restarts (patient tabs). */
  draftKey?: string;
  interventionsStore?: InterventionsStore;
  assessmentStore?: AssessmentStore;
  /** Correcting a saved record: Save returns to it, not to the next step. */
  editing?: boolean;
}

type SectionKey = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
const ALL_OPEN: Record<SectionKey, boolean> = {
  A: true,
  B: true,
  C: true,
  D: true,
  E: true,
  F: true,
};

export function PrepareEvacuationScreen({
  patient,
  assessmentId,
  handoverId,
  recordedBy,
  station,
  onCancel,
  onSaved,
  store,
  draftKey,
  interventionsStore,
  assessmentStore,
  editing = false,
}: PrepareEvacuationScreenProps) {
  const { width } = useWindowDimensions();
  const wide = width >= 900;
  const evacuations = useMemo(() => store ?? getEvacuationStore(), [store]);

  const [form, setForm, clearDraft] = useDraftState<EvacuationForm>(
    draftKey,
    () => {
      const now = new Date();
      return {
        procedure: null,
        date: toDateValue(now),
        time: toTimeValue(now),
        assistedByMo: null,
        assistedByNa: null,
        condition: null,
        conditionNotes: '',
        mode: null,
      };
    },
  );
  // Saved before (the medic came back to this step): show those answers.
  const { saved, loading } = useSavedStep(
    () => evacuations.findByAssessment(assessmentId),
    draftKey,
    evacuationToForm,
    setForm,
  );
  const [latestTriage, setLatestTriage] = useState<TriageCategory | null>(null);
  const [errors, setErrors] = useState<EvacuationErrors>({});
  const [open, setOpen] = useState<Record<SectionKey, boolean>>(ALL_OPEN);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Pre-fill the condition with the latest triage of this evacuation.
  useEffect(() => {
    let cancelled = false;
    const find = async (): Promise<TriageCategory | null> => {
      const r = await (
        interventionsStore ?? getInterventionsStore()
      ).findByAssessment(assessmentId);
      if (r) {
        return r.triage.category;
      }
      const a = await (assessmentStore ?? getAssessmentStore()).get(
        assessmentId,
      );
      return a?.incident.status ?? null;
    };
    find()
      .then(latest => {
        if (!cancelled && latest) {
          setLatestTriage(latest);
          setForm(prev =>
            prev.condition ? prev : { ...prev, condition: latest },
          );
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [assessmentId, interventionsStore, assessmentStore, setForm]);

  const set = <K extends keyof EvacuationForm>(
    key: K,
    value: EvacuationForm[K],
  ) => {
    setForm(prev => ({ ...prev, [key]: value }));
    if (errors[key]) {
      setErrors(prev => ({ ...prev, [key]: undefined }));
    }
  };
  const toggleSection = (key: SectionKey) =>
    setOpen(prev => ({ ...prev, [key]: !prev[key] }));

  const save = async () => {
    if (saving || loading) {
      return;
    }
    const result = validateEvacuation(form);
    if (!result.ok) {
      setErrors(result.errors);
      setOpen(ALL_OPEN);
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      if (saved) {
        await evacuations.update(saved.id, result.value, recordedBy);
        await refreshEvacuationHistory(assessmentId);
      } else {
        await evacuations.save(result.value, {
          assessmentId,
          handoverId,
          patientKeys: patient.keys,
          patientLabel: patientLabel(patient),
          recordedBy,
        });
      }
      clearDraft();
      onSaved();
    } catch {
      setSaveError(
        'The evacuation could not be saved on this tablet. Try again.',
      );
    } finally {
      setSaving(false);
    }
  };

  const errorCount = Object.values(errors).filter(Boolean).length;
  const half = wide ? styles.half : styles.full;
  const staysAt = stayUnit(form.procedure);
  const atRap = staysAt !== null;
  const when = atRap ? 'decision' : 'evacuation';
  const changed =
    latestTriage !== null &&
    form.condition !== null &&
    form.condition !== latestTriage;

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <AppHeader
        eyebrow={APP_BRAND}
        title="Prepare Evacuation"
        onBack={onCancel}
        right={<EvacuationBadge kind="IN_TRANSIT" label="In transit" />}
      />
      <KeyboardAwareScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {/* Who */}
        <View style={styles.patient}>
          <Icon name="user" size={26} color={colors.primary} />
          <View style={styles.flex}>
            <Text style={styles.patientName}>
              {patient.name ?? 'Unidentified casualty'}
            </Text>
            <Text style={styles.patientMeta}>
              {patient.idLabel} {patient.id}
            </Text>
          </View>
          <StatusBadge label="Handover details saved" tone="success" />
        </View>

        {/* A — Evacuation procedure: the next action for this casualty */}
        <FormSection
          letter="A"
          title="Evacuation Procedure"
          open={open.A}
          onToggle={() => toggleSection('A')}
        >
          <Text style={styles.hint}>
            Select the next action for this casualty.
          </Text>
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel="Evacuation procedure"
          >
            {proceduresFor(station, form.procedure).map(p => {
              const selected = form.procedure === p.value;
              return (
                <React.Fragment key={p.value}>
                  <Pressable
                    onPress={() => set('procedure', p.value)}
                    accessibilityRole="radio"
                    accessibilityLabel={`${p.label} (${p.meaning})`}
                    accessibilityState={{ selected, checked: selected }}
                    style={({ pressed }) => [
                      styles.mode,
                      selected && styles.modeOn,
                      pressed && !selected && styles.pressed,
                    ]}
                  >
                    <View style={[styles.box, selected && styles.boxOn]}>
                      {selected ? (
                        <Icon name="check" size={18} color={colors.onPrimary} />
                      ) : null}
                    </View>
                    <View style={styles.flex}>
                      <Text style={styles.modeLabel}>{p.label}</Text>
                      <Text style={styles.modeMeaning}>{p.meaning}</Text>
                    </View>
                  </Pressable>
                  {selected && asksHospital(p.value) ? (
                    <View style={styles.nested}>
                      <Text style={styles.nestedLabel}>
                        Which hospital? (optional)
                      </Text>
                      <View
                        style={styles.hospitals}
                        accessibilityRole="radiogroup"
                        accessibilityLabel="Which hospital"
                      >
                        {HOSPITALS.map(h => {
                          const on = form.hospital === h.value;
                          return (
                            <Pressable
                              key={h.value}
                              onPress={() =>
                                set('hospital', on ? null : h.value)
                              }
                              accessibilityRole="radio"
                              accessibilityLabel={`${h.meaning} (${h.label})`}
                              accessibilityState={{ selected: on, checked: on }}
                              style={({ pressed }) => [
                                styles.hospital,
                                on && styles.hospitalOn,
                                pressed && !on && styles.pressed,
                              ]}
                            >
                              <Text
                                style={[
                                  styles.hospitalCode,
                                  on && styles.hospitalTextOn,
                                ]}
                              >
                                {h.label}
                              </Text>
                              <Text
                                style={[
                                  styles.hospitalName,
                                  on && styles.hospitalTextOn,
                                ]}
                              >
                                {h.meaning}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                      <FormField
                        label="Hospital name / additional notes (optional)"
                        value={form.destinationNote ?? ''}
                        onChangeText={v => set('destinationNote', v)}
                        placeholder="e.g. 151 Base Hospital, surgical ward informed"
                        multiline
                        maxLength={300}
                      />
                    </View>
                  ) : null}
                </React.Fragment>
              );
            })}
          </View>
          {form.procedure ? (
            <View style={styles.selected} accessibilityLiveRegion="polite">
              <Text style={styles.selectedLabel}>Selected action</Text>
              <Text style={styles.selectedValue}>
                {procedureAction(form.procedure, form.hospital ?? null)}
              </Text>
            </View>
          ) : null}
          {errors.procedure ? (
            <Text style={styles.error}>{errors.procedure}</Text>
          ) : null}
        </FormSection>

        {/* B — Date and time of evacuation (or of the decision to stay) */}
        <FormSection
          letter="B"
          title={
            atRap ? 'Date & Time of Decision' : 'Date & Time of Evacuation'
          }
          open={open.B}
          onToggle={() => toggleSection('B')}
        >
          <View style={styles.grid}>
            <View style={half}>
              <DateField
                label={`Date of ${when}`}
                value={form.date}
                onChange={v => set('date', v)}
                maximumDate={new Date()}
                error={errors.date}
              />
            </View>
            <View style={half}>
              <TimeField
                label={`Time of ${when}`}
                value={form.time}
                onChange={v => set('time', v)}
                error={errors.time}
              />
            </View>
          </View>
        </FormSection>

        {/* C — Assisted by MO */}
        <FormSection
          letter="C"
          title="Assisted by Medical Officer (MO)"
          open={open.C}
          onToggle={() => toggleSection('C')}
        >
          <ChoiceQuestion
            label="Assisted by medical officer?"
            value={form.assistedByMo}
            options={YES_NO}
            onChange={v => set('assistedByMo', v)}
            error={errors.assistedByMo}
          />
        </FormSection>

        {/* D — Assisted by NA */}
        <FormSection
          letter="D"
          title="Assisted by Nursing Assistant (NA)"
          open={open.D}
          onToggle={() => toggleSection('D')}
        >
          <ChoiceQuestion
            label="Assisted by nursing assistant?"
            value={form.assistedByNa}
            options={YES_NO}
            onChange={v => set('assistedByNa', v)}
            error={errors.assistedByNa}
          />
        </FormSection>

        {/* E — Patient condition during evacuation */}
        <FormSection
          letter="E"
          title={
            atRap ? 'Patient Condition' : 'Patient Condition During Evacuation'
          }
          open={open.E}
          onToggle={() => toggleSection('E')}
        >
          <Text style={styles.hint}>
            {latestTriage
              ? `Latest triage: ${latestTriage}. Change it if the casualty’s condition has changed.`
              : 'Select the casualty’s condition.'}
          </Text>
          <TriageCards
            label="Patient condition during evacuation"
            value={form.condition}
            onChange={v => set('condition', v)}
            wide={wide}
          />
          {errors.condition ? (
            <Text style={styles.error}>{errors.condition}</Text>
          ) : null}
          {changed ? (
            <Notice
              tone="warning"
              title={`Condition changed: ${latestTriage} → ${form.condition}`}
              message="Both are kept on the patient’s record."
            />
          ) : null}
          <FormField
            label="Condition notes"
            value={form.conditionNotes}
            onChangeText={v => set('conditionNotes', v)}
            placeholder="e.g. stable, under monitoring"
            multiline
            maxLength={300}
          />
        </FormSection>

        {/* F — Mode of evacuation (not asked when continuing at the RAP) */}
        {atRap ? null : (
          <FormSection
            letter="F"
            title="Mode of Evacuation"
            open={open.F}
            onToggle={() => toggleSection('F')}
          >
            <Text style={styles.hint}>Select one.</Text>
            <View
              accessibilityRole="radiogroup"
              accessibilityLabel="Mode of evacuation"
            >
              {MODES.map(m => {
                const selected = form.mode === m.value;
                return (
                  <Pressable
                    key={m.value}
                    onPress={() => set('mode', m.value)}
                    accessibilityRole="radio"
                    accessibilityLabel={`${m.label} (${m.meaning})`}
                    accessibilityState={{ selected, checked: selected }}
                    style={({ pressed }) => [
                      styles.mode,
                      selected && styles.modeOn,
                      pressed && !selected && styles.pressed,
                    ]}
                  >
                    <View style={[styles.box, selected && styles.boxOn]}>
                      {selected ? (
                        <Icon name="check" size={18} color={colors.onPrimary} />
                      ) : null}
                    </View>
                    <Text style={styles.modeLabel}>{m.label}</Text>
                    <Text style={styles.modeMeaning}>({m.meaning})</Text>
                  </Pressable>
                );
              })}
            </View>
            {errors.mode ? (
              <Text style={styles.error}>{errors.mode}</Text>
            ) : null}
          </FormSection>
        )}

        {editing ? null : (
          <Notice
            tone="warning"
            title="Final step"
            message={
              atRap
                ? `Saving completes this record with the decision to continue treatment at the ${staysAt}. Later corrections are made from the casualty’s history.`
                : 'Saving completes the evacuation record. The casualty shows as Handed over. Later corrections are made from the casualty’s history.'
            }
          />
        )}
        {errorCount ? (
          <Notice
            tone="error"
            title="CHECK THE HIGHLIGHTED FIELDS"
            message={`${errorCount} ${
              errorCount === 1 ? 'field needs' : 'fields need'
            } attention before saving.`}
          />
        ) : null}
        {saved ? <Notice {...SAVED_STEP_NOTICE} /> : null}
        {saveError ? (
          <Notice tone="error" title="NOT SAVED" message={saveError} />
        ) : null}

        <View style={[styles.actions, wide && styles.actionsWide]}>
          <View style={wide ? styles.actionMain : undefined}>
            <PrimaryButton
              title={editing ? 'Save changes' : 'Save'}
              onPress={save}
              loading={saving}
              accessibilityHint={
                editing
                  ? 'Updates this record and returns to it'
                  : 'Completes the evacuation record'
              }
            />
          </View>
          <View style={wide ? styles.actionSide : undefined}>
            <SecondaryButton title="Cancel" onPress={onCancel} />
          </View>
        </View>
      </KeyboardAwareScrollView>
    </SafeAreaView>
  );
}

/* -------------------------------- Styles -------------------------------- */

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.background },
  scroll: { flex: 1, backgroundColor: '#F3F5F8' },
  content: { padding: spacing.lg, gap: spacing.lg },
  flex: { flex: 1, minWidth: 0 },
  pressed: { backgroundColor: colors.surface },

  patient: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.lg + 2,
    borderWidth: layout.borderWidth,
    borderColor: colors.divider,
    backgroundColor: colors.background,
  },
  patientName: {
    ...typography.label,
    fontSize: 18,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  patientMeta: { ...typography.caption, color: colors.textSecondary },

  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.lg },
  // Narrow (portrait / phone): one field per row. Without a width a field
  // in the wrapping row shrinks to its content and typed values vanish.
  full: { width: '100%' },
  half: { flexBasis: '45%', flexGrow: 1, minWidth: 0 },
  hint: { ...typography.helper, color: colors.textSecondary },
  error: { ...typography.helper, fontWeight: '700', color: colors.error },

  mode: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    marginBottom: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.divider,
    backgroundColor: colors.background,
  },
  modeOn: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySurface,
  },
  box: {
    width: 28,
    height: 28,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: colors.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
  },
  boxOn: { borderColor: colors.primary, backgroundColor: colors.primary },
  modeLabel: { fontSize: 18, fontWeight: '700', color: colors.textPrimary },
  selected: {
    marginTop: spacing.xs,
    padding: spacing.md,
    gap: 2,
    borderRadius: radius.md,
    borderLeftWidth: 4,
    borderLeftColor: colors.primary,
    backgroundColor: colors.primarySurface,
  },
  selectedLabel: { ...typography.caption, color: colors.textSecondary },
  selectedValue: { fontSize: 18, fontWeight: '700', color: colors.primary },
  modeMeaning: { ...typography.body, color: colors.textSecondary },

  nested: {
    gap: spacing.md,
    marginBottom: spacing.sm,
    marginLeft: spacing.xl,
    padding: spacing.md,
    borderRadius: radius.md,
    borderLeftWidth: 4,
    borderLeftColor: colors.primary,
    backgroundColor: '#F7F9FC',
  },
  nestedLabel: { ...typography.label, color: colors.textPrimary },
  hospitals: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  hospital: {
    flexGrow: 1,
    flexBasis: 160,
    minHeight: 56,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.borderStrong,
    backgroundColor: colors.background,
  },
  hospitalOn: { borderColor: colors.primary, backgroundColor: colors.primary },
  hospitalCode: { fontSize: 18, fontWeight: '800', color: colors.textPrimary },
  hospitalName: { ...typography.caption, color: colors.textSecondary },
  hospitalTextOn: { color: colors.onPrimary },

  actions: { gap: spacing.md },
  actionsWide: { flexDirection: 'row' },
  actionMain: { flex: 1.4 },
  actionSide: { flex: 1 },
});
