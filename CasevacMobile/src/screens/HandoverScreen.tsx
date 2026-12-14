/**
 * M13 — Handover Details (client screen 8).
 *
 * Opens after Save on Interventions & Triage. Sections:
 *   A Place of initiation — RAP / ADS / FSC (pre-selected with the place this
 *     tablet last handed over from)
 *   B Date and time of initiation — pickers, filled with now
 *   C Receiving medical officer — the tablet's medical officers are listed
 *     before anything is typed; searching (name or personnel ID) covers
 *     medics too. Pick one to see their photo, name, rank, designation, age,
 *     ID, unit; or enter details by hand when they are not on the list
 *   D Next course of action — for the unit the medic is logged in at
 *     (RAP / ADS): Continue Treatment at that unit · Evacuate to Another
 *     Medical Facility · Other (asks for details)
 * Save & Continue marks the casualty "In transit" and opens Prepare
 * Evacuation (9), whose Save completes the record.
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  Image,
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
  handoverToForm,
  refreshEvacuationHistory,
  useSavedStep,
} from '../services/evacuation/editing';
import {
  AppHeader,
  FormField,
  Icon,
  Notice,
  PrimaryButton,
  SecondaryButton,
  StatusBadge,
} from '../components';
import { FormSection } from '../components/formParts';
import { DateField, TimeField } from '../components/pickers';
import { toDateValue, toTimeValue } from '../services/evacuation/assessment';
import {
  EMPTY_MANUAL_OFFICER,
  PLACES,
  nextActionsFor,
  getHandoverStore,
  officerFromStaff,
  validateHandover,
  type HandoverErrors,
  type HandoverForm,
  type HandoverRecord,
  type HandoverStore,
  type ManualOfficer,
  type ReceivingOfficer,
} from '../services/evacuation/handover';
import { getActiveIdentityDirectory } from '../services/identity/provisioningStore';
import { STATION_MEANING, type LoginStation } from '../services/auth/station';
import type {
  IdentityDirectory,
  StaffMember,
} from '../services/identity/types';
import {
  colors,
  fonts,
  layout,
  radius,
  spacing,
  typography,
} from '../theme/tokens';
import { ageFrom } from '../utils/format';
import { patientLabel, type AssessmentPatient } from './AssessmentScreen';

interface HandoverScreenProps {
  patient: AssessmentPatient;
  assessmentId: string;
  interventionsId: string | null;
  recordedBy: string;
  /** Medical unit the medic is logged in at; sets the "continue" option. */
  station: LoginStation;
  onCancel: () => void;
  /** Called with the saved record; the flow continues to Prepare Evacuation. */
  onSaved: (record: HandoverRecord) => void;
  /** Injected in tests; default to this tablet's store / staff list. */
  store?: HandoverStore;
  /** Keeps unsaved input across tab switches and restarts (patient tabs). */
  draftKey?: string;
  directory?: IdentityDirectory;
  /** Correcting a saved record: Save returns to it, not to the next step. */
  editing?: boolean;
}

type SectionKey = 'A' | 'B' | 'C' | 'D';

/** Medical officers listed before anything is typed (the rest by search). */
const MEDICAL_OFFICER_LIST_LIMIT = 20;

function initials(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean);
  return (
    (parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')
  ).toUpperCase();
}

function Avatar({
  photo,
  name,
  size,
}: {
  photo: string | null;
  name: string;
  size: number;
}) {
  return (
    <View
      style={[
        styles.avatar,
        { width: size, height: size, borderRadius: size / 6 },
      ]}
    >
      {photo ? (
        <Image
          source={{ uri: photo }}
          style={{ width: size, height: size }}
          accessibilityLabel={`Photo of ${name}`}
        />
      ) : (
        <Text
          style={[styles.avatarText, { fontSize: size / 2.8 }]}
          accessibilityLabel="No photo on file"
        >
          {initials(name) || '?'}
        </Text>
      )}
    </View>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  const shown = value || 'Not recorded';
  return (
    <View
      style={styles.detail}
      accessible
      accessibilityLabel={`${label}: ${shown}`}
    >
      <Text style={styles.detailLabel}>{label}</Text>
      <Text
        style={[styles.detailValue, !value && styles.muted]}
        numberOfLines={2}
      >
        {shown}
      </Text>
    </View>
  );
}

/** Full details of the receiving officer. Also used by the history report. */
export function OfficerCard({ officer }: { officer: ReceivingOfficer }) {
  const age = ageFrom(officer.dateOfBirth);
  return (
    <View style={styles.officer}>
      <Avatar photo={officer.photo} name={officer.fullName} size={112} />
      <View style={styles.officerBody}>
        <View style={styles.officerHead}>
          <Text style={styles.officerName} accessibilityRole="header">
            {officer.fullName}
          </Text>
          {officer.source === 'MANUAL' ? (
            <StatusBadge
              label="Entered by hand — not verified"
              tone="warning"
            />
          ) : (
            <StatusBadge label="From staff list" tone="success" />
          )}
        </View>
        <View style={styles.details}>
          <Detail label="Rank" value={officer.rank} />
          <Detail label="Designation" value={officer.designation} />
          <Detail label="Role" value={officer.roleLabel} />
          <Detail label="Age" value={age === null ? '' : `${age} years`} />
          <Detail label="Personnel ID" value={officer.displayId} />
          <Detail label="Unit / facility" value={officer.unit} />
          <Detail label="Contact phone" value={officer.contactPhone} />
        </View>
      </View>
    </View>
  );
}

function StaffRow({
  staff,
  onPress,
}: {
  staff: StaffMember;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Select ${staff.rank} ${staff.fullName}, ${staff.displayId}`}
      style={({ pressed }) => [styles.staffRow, pressed && styles.pressed]}
    >
      <Avatar photo={staff.photo} name={staff.fullName} size={52} />
      <View style={styles.flex}>
        <Text style={styles.staffName} numberOfLines={1}>
          {[staff.rank, staff.fullName].filter(Boolean).join(' ')}
        </Text>
        <Text style={styles.staffMeta} numberOfLines={1}>
          {[staff.designation || staff.roleLabel, staff.unit]
            .filter(Boolean)
            .join(' · ')}
        </Text>
      </View>
      <Text style={styles.staffId}>{staff.displayId}</Text>
      <Icon name="chevronRight" size={20} color={colors.textSecondary} />
    </Pressable>
  );
}

export function HandoverScreen({
  patient,
  assessmentId,
  interventionsId,
  recordedBy,
  station,
  onCancel,
  onSaved,
  store,
  draftKey,
  directory,
  editing = false,
}: HandoverScreenProps) {
  const { width } = useWindowDimensions();
  const wide = width >= 900;
  const handovers = useMemo(() => store ?? getHandoverStore(), [store]);
  const staffList = useMemo(
    () => directory ?? getActiveIdentityDirectory(),
    [directory],
  );

  const [form, setForm, clearDraft] = useDraftState<HandoverForm>(
    draftKey,
    () => {
      const now = new Date();
      return {
        place: null,
        date: toDateValue(now),
        time: toTimeValue(now),
        officer: null,
        manualEntry: false,
        manual: EMPTY_MANUAL_OFFICER,
        nextAction: null,
        nextActionOther: '',
      };
    },
  );
  // Saved before (the medic came back to this step): show those answers.
  const { saved, loading } = useSavedStep(
    () => handovers.findByAssessment(assessmentId),
    draftKey,
    handoverToForm,
    setForm,
  );
  const [placeHint, setPlaceHint] = useState(false);
  const [errors, setErrors] = useState<HandoverErrors>({});
  const [open, setOpen] = useState<Record<SectionKey, boolean>>({
    A: true,
    B: true,
    C: true,
    D: true,
  });
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<StaffMember[]>([]);
  const [staffCount, setStaffCount] = useState<number | null>(null);
  // Shown before anything is typed, so an officer can be picked directly.
  const [officers, setOfficers] = useState<{
    officers: StaffMember[];
    total: number;
  }>({ officers: [], total: 0 });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Pre-select the place this tablet last handed over from.
  useEffect(() => {
    let cancelled = false;
    handovers.lastPlace().then(last => {
      if (!cancelled && last) {
        setForm(prev => (prev.place ? prev : { ...prev, place: last }));
        setPlaceHint(true);
      }
    });
    staffList
      .staffCount()
      .then(n => !cancelled && setStaffCount(n))
      .catch(() => !cancelled && setStaffCount(0));
    staffList
      .listMedicalOfficers(MEDICAL_OFFICER_LIST_LIMIT)
      .then(list => !cancelled && setOfficers(list))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [handovers, staffList, setForm]);

  useEffect(() => {
    let cancelled = false;
    staffList
      .searchStaff(query, 8)
      .then(found => !cancelled && setResults(found))
      .catch(() => !cancelled && setResults([]));
    return () => {
      cancelled = true;
    };
  }, [query, staffList]);

  const set = <K extends keyof HandoverForm>(
    key: K,
    value: HandoverForm[K],
  ) => {
    setForm(prev => ({ ...prev, [key]: value }));
    if (errors[key]) {
      setErrors(prev => ({ ...prev, [key]: undefined }));
    }
  };
  const setManual = (patch: Partial<ManualOfficer>) => {
    setForm(prev => ({ ...prev, manual: { ...prev.manual, ...patch } }));
    setErrors(prev => ({ ...prev, manualName: undefined, officer: undefined }));
  };
  const typing = query.trim().length > 0;
  const shownStaff = typing ? results : officers.officers;

  const selectStaff = (s: StaffMember) => {
    setForm(prev => ({
      ...prev,
      officer: officerFromStaff(s),
      manualEntry: false,
    }));
    setErrors(prev => ({ ...prev, officer: undefined }));
    setQuery('');
  };
  const toggleSection = (key: SectionKey) =>
    setOpen(prev => ({ ...prev, [key]: !prev[key] }));

  const save = async () => {
    if (saving || loading) {
      return;
    }
    const result = validateHandover(form);
    if (!result.ok) {
      setErrors(result.errors);
      setOpen({ A: true, B: true, C: true, D: true });
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      let record: HandoverRecord;
      if (saved) {
        record = await handovers.update(
          saved.id,
          result.value,
          recordedBy,
        );
        await refreshEvacuationHistory(assessmentId);
      } else {
        record = await handovers.save(result.value, {
          assessmentId,
          interventionsId,
          patientKeys: patient.keys,
          patientLabel: patientLabel(patient),
          recordedBy,
        });
      }
      clearDraft();
      onSaved(record);
    } catch {
      setSaveError(
        'The handover could not be saved on this tablet. Try again.',
      );
    } finally {
      setSaving(false);
    }
  };

  const errorCount = Object.values(errors).filter(Boolean).length;
  const half = wide ? styles.half : styles.full;

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <AppHeader
        eyebrow={APP_BRAND}
        title="Handover Details"
        onBack={onCancel}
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
          <StatusBadge label="Assessment & triage saved" tone="success" />
        </View>

        {/* A — Place of initiation */}
        <FormSection
          letter="A"
          title="Place of Initiation"
          open={open.A}
          onToggle={() => toggleSection('A')}
        >
          <View
            style={[styles.places, wide && styles.placesWide]}
            accessibilityRole="radiogroup"
            accessibilityLabel="Place of initiation"
          >
            {PLACES.map((p, i) => {
              const selected = form.place === p.value;
              return (
                <Pressable
                  key={p.value}
                  onPress={() => {
                    set('place', p.value);
                    setPlaceHint(false);
                  }}
                  accessibilityRole="radio"
                  accessibilityLabel={`${i + 1}. ${p.label}, ${p.meaning}`}
                  accessibilityState={{ selected }}
                  style={({ pressed }) => [
                    styles.place,
                    selected && styles.placeOn,
                    pressed && !selected && styles.pressed,
                  ]}
                >
                  <Text
                    style={[styles.placeNumber, selected && styles.onPrimary]}
                  >
                    {i + 1}
                  </Text>
                  <View style={styles.flex}>
                    <Text
                      style={[styles.placeLabel, selected && styles.onPrimary]}
                    >
                      {p.label}
                    </Text>
                    <Text
                      style={[
                        styles.placeMeaning,
                        selected && styles.onPrimary,
                      ]}
                    >
                      {p.meaning}
                    </Text>
                  </View>
                  {selected ? (
                    <Icon name="check" size={22} color={colors.onPrimary} />
                  ) : null}
                </Pressable>
              );
            })}
          </View>
          {placeHint && form.place && !saved ? (
            <Text style={styles.hint}>
              Pre-selected: last place used on this tablet. Change it if needed.
            </Text>
          ) : null}
          {errors.place ? (
            <Text style={styles.error}>{errors.place}</Text>
          ) : null}
        </FormSection>

        {/* B — Date and time of initiation */}
        <FormSection
          letter="B"
          title="Date & Time of Initiation"
          open={open.B}
          onToggle={() => toggleSection('B')}
        >
          <View style={styles.grid}>
            <View style={half}>
              <DateField
                label="Date of initiation"
                value={form.date}
                onChange={v => set('date', v)}
                maximumDate={new Date()}
                error={errors.date}
              />
            </View>
            <View style={half}>
              <TimeField
                label="Time of initiation"
                value={form.time}
                onChange={v => set('time', v)}
                error={errors.time}
              />
            </View>
          </View>
        </FormSection>

        {/* C — Receiving medical officer */}
        <FormSection
          letter="C"
          title="Details of Medical Officer"
          open={open.C}
          onToggle={() => toggleSection('C')}
        >
          <Text style={styles.hint}>The officer receiving the casualty.</Text>
          {form.officer && !form.manualEntry ? (
            <>
              <OfficerCard officer={form.officer} />
              <SecondaryButton
                title="Change officer"
                onPress={() => set('officer', null)}
              />
            </>
          ) : form.manualEntry ? (
            <View style={styles.nested}>
              <Notice
                tone="warning"
                title="Officer not on the staff list"
                message="Enter what you know. These details are marked as not verified."
              />
              <View style={styles.grid}>
                <View style={half}>
                  <FormField
                    label="Officer name"
                    required
                    value={form.manual.fullName}
                    onChangeText={v => setManual({ fullName: v })}
                    maxLength={100}
                    error={errors.manualName}
                  />
                </View>
                <View style={half}>
                  <FormField
                    label="Officer rank"
                    value={form.manual.rank}
                    onChangeText={v => setManual({ rank: v })}
                    maxLength={40}
                  />
                </View>
                <View style={half}>
                  <FormField
                    label="Officer ID"
                    value={form.manual.displayId}
                    onChangeText={v => setManual({ displayId: v })}
                    autoCapitalize="characters"
                    maxLength={30}
                  />
                </View>
                <View style={half}>
                  <FormField
                    label="Officer unit / facility"
                    value={form.manual.unit}
                    onChangeText={v => setManual({ unit: v })}
                    maxLength={80}
                  />
                </View>
                <View style={half}>
                  <FormField
                    label="Officer designation"
                    value={form.manual.designation}
                    onChangeText={v => setManual({ designation: v })}
                    maxLength={60}
                  />
                </View>
              </View>
              <SecondaryButton
                title="Search the staff list instead"
                onPress={() => set('manualEntry', false)}
              />
            </View>
          ) : (
            <>
              <FormField
                label="Search officer by name or ID"
                value={query}
                onChangeText={setQuery}
                placeholder="e.g. Meera or MED-00003"
                autoCorrect={false}
                leading={
                  <Icon name="search" size={20} color={colors.textSecondary} />
                }
                error={errors.officer}
              />
              {staffCount === 0 ? (
                <Notice
                  tone="warning"
                  title="No staff list on this tablet"
                  message="Sign in online once to download the medical officers from the dashboard, or enter the officer’s details by hand."
                />
              ) : typing && results.length === 0 ? (
                <Text style={styles.hint}>
                  No officer matches “{query.trim()}”.
                </Text>
              ) : !typing && staffCount && officers.total === 0 ? (
                <Text style={styles.hint}>
                  No medical officers on this tablet’s staff list. Type a name
                  or ID to search medics.
                </Text>
              ) : !typing && officers.total > 0 ? (
                <Text style={styles.hint}>
                  {officers.total > officers.officers.length
                    ? `Medical officers on this tablet — showing ${officers.officers.length} of ${officers.total}. Type a name or ID to find others, or medics.`
                    : 'Medical officers on this tablet. Type a name or ID to search medics too.'}
                </Text>
              ) : null}
              {shownStaff.length ? (
                <View style={styles.results}>
                  {shownStaff.map(s => (
                    <StaffRow
                      key={s.staffId}
                      staff={s}
                      onPress={() => selectStaff(s)}
                    />
                  ))}
                </View>
              ) : null}
              <SecondaryButton
                title="Officer not in list — enter details"
                icon={<Icon name="userPlus" size={20} color={colors.primary} />}
                onPress={() => {
                  set('manualEntry', true);
                  setErrors(prev => ({ ...prev, officer: undefined }));
                }}
              />
            </>
          )}
        </FormSection>

        {/* D — Next course of action */}
        <FormSection
          letter="D"
          title="Next Course of Action"
          open={open.D}
          onToggle={() => toggleSection('D')}
        >
          <View
            style={styles.unitLine}
            accessible
            accessibilityLabel={`Current medical unit: ${station}, ${STATION_MEANING[station]}`}
          >
            <Icon name="hospital" size={18} color={colors.textSecondary} />
            <Text style={styles.unitLabel}>Current Medical Unit:</Text>
            <Text style={styles.unitValue}>{station}</Text>
          </View>
          <Text style={styles.hint}>
            Select the next action for this casualty.
          </Text>
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel="Next course of action"
          >
            {nextActionsFor(station, form.nextAction).map(a => {
              const selected = form.nextAction === a.value;
              return (
                <Pressable
                  key={a.value}
                  onPress={() => set('nextAction', a.value)}
                  accessibilityRole="radio"
                  accessibilityLabel={a.label}
                  accessibilityHint={a.hint || undefined}
                  accessibilityState={{ selected, checked: selected }}
                  style={({ pressed }) => [
                    styles.action,
                    selected && styles.actionOn,
                    pressed && !selected && styles.pressed,
                  ]}
                >
                  <View style={[styles.radio, selected && styles.radioOn]}>
                    {selected ? <View style={styles.radioDot} /> : null}
                  </View>
                  <View style={styles.flex}>
                    <Text
                      style={[
                        styles.actionLabel,
                        selected && styles.actionLabelOn,
                      ]}
                    >
                      {a.label}
                    </Text>
                    {a.hint ? <Text style={styles.hint}>{a.hint}</Text> : null}
                  </View>
                </Pressable>
              );
            })}
          </View>
          {form.nextAction === 'OTHER' ? (
            <FormField
              label="Enter details"
              value={form.nextActionOther}
              onChangeText={v => set('nextActionOther', v)}
              maxLength={200}
              error={errors.nextActionOther}
            />
          ) : null}
          {errors.nextAction ? (
            <Text style={styles.error}>{errors.nextAction}</Text>
          ) : null}
        </FormSection>

        {editing ? null : (
          <Notice
            tone="warning"
            title="Next: Prepare Evacuation"
            message="Saving marks the casualty In transit. The handover is complete once Prepare Evacuation is saved."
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
              title={editing ? 'Save changes' : 'Save & Continue'}
              onPress={save}
              loading={saving}
              accessibilityHint={
                editing
                  ? 'Updates this record and returns to it'
                  : 'Saves the handover details and opens Prepare Evacuation'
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
  muted: { color: colors.textSecondary, fontWeight: '400' },
  onPrimary: { color: colors.onPrimary },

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
  nested: {
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    borderLeftWidth: 4,
    borderLeftColor: colors.warning,
    backgroundColor: '#FFFBF2',
  },

  places: { gap: spacing.sm },
  placesWide: { flexDirection: 'row' },
  place: {
    flex: 1,
    minHeight: 72,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    borderWidth: 2,
    borderColor: colors.borderStrong,
    backgroundColor: colors.background,
  },
  placeOn: { borderColor: colors.primary, backgroundColor: colors.primary },
  placeNumber: {
    width: 22,
    fontSize: 18,
    fontWeight: '800',
    color: colors.textSecondary,
  },
  placeLabel: { fontSize: 20, fontWeight: '800', color: colors.textPrimary },
  placeMeaning: { ...typography.caption, color: colors.textSecondary },

  results: {
    borderWidth: layout.borderWidth,
    borderColor: colors.divider,
    borderRadius: radius.md,
    overflow: 'hidden',
  },
  staffRow: {
    minHeight: 68,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.divider,
    backgroundColor: colors.background,
  },
  staffName: {
    ...typography.label,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  staffMeta: { ...typography.caption, color: colors.textSecondary },
  staffId: {
    fontFamily: fonts.mono,
    fontSize: 14,
    color: colors.textSecondary,
  },

  avatar: {
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primarySurface,
    borderWidth: layout.borderWidth,
    borderColor: colors.divider,
  },
  avatarText: { fontWeight: '700', color: colors.primary },

  officer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.lg,
    padding: spacing.lg,
    borderRadius: radius.lg,
    borderWidth: 2,
    borderColor: colors.primary,
    backgroundColor: colors.primarySurface,
  },
  officerBody: { flex: 1, minWidth: 260, gap: spacing.md },
  officerHead: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
  },
  officerName: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  details: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  detail: {
    flexBasis: '30%',
    flexGrow: 1,
    minWidth: 150,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    backgroundColor: colors.background,
  },
  detailLabel: { ...typography.helper, color: colors.textSecondary },
  detailValue: {
    ...typography.label,
    fontWeight: '700',
    color: colors.textPrimary,
  },

  unitLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  unitLabel: { ...typography.label, color: colors.textSecondary },
  unitValue: {
    ...typography.label,
    fontWeight: '800',
    color: colors.textPrimary,
  },
  action: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    marginBottom: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.divider,
    backgroundColor: colors.background,
  },
  actionOn: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySurface,
  },
  radio: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 2,
    borderColor: colors.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
  },
  radioOn: { borderColor: colors.primary },
  radioDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: colors.primary,
  },
  actionLabel: {
    ...typography.body,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  actionLabelOn: { fontWeight: '700', color: colors.primary },

  actions: { gap: spacing.md },
  actionsWide: { flexDirection: 'row' },
  actionMain: { flex: 1.4 },
  actionSide: { flex: 1 },
});
