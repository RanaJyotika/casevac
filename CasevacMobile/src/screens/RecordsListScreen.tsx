/**
 * The full list behind Home's "View all" and alert buttons.
 *
 *   mine     — every record this medic made; filter by All / Active /
 *              Handed over / Deleted
 *   active   — this medic's evacuations not handed over yet, with Continue
 *   red-wait, handover, reassess — the casualties behind that Home alert,
 *              recorded by anyone on this tablet
 *
 * Tapping a record opens the casualty's history. Everything comes from this
 * tablet, so it works offline.
 */
import React, { useMemo, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { APP_BRAND } from '../brand';
import {
  AppHeader,
  EvacuationRows,
  FormField,
  Icon,
  PillToggle,
  RecentRecordRows,
  SecondaryButton,
} from '../components';
import {
  activeEvacuationsBy,
  ALERT_FILTERS,
  recordsBy,
  type CasualtySummary,
} from '../services/dashboard/dashboardStats';
import { useLiveDashboard } from '../services/dashboard/useLiveDashboard';
import { colors, layout, radius, spacing, typography } from '../theme/tokens';

export type RecordsView =
  | 'mine'
  | 'active'
  | 'red-wait'
  | 'handover'
  | 'reassess';
export type RecordsFilter = 'all' | 'active' | 'handed-over' | 'deleted';

/** What the medic had typed and picked, kept while a record is open. */
export interface RecordsListState {
  query: string;
  filter: RecordsFilter;
}

interface RecordsListScreenProps {
  view: RecordsView;
  /** Signed-in user, whose records "mine" and "active" list. */
  userId: string;
  initial?: RecordsListState;
  onBack: () => void;
  onOpenRecord: (row: CasualtySummary, state: RecordsListState) => void;
  onContinue: (assessmentId: string) => void;
}

const PAGE = 50;
const COMPACT_BELOW = 720;

const TITLE: Record<RecordsView, string> = {
  mine: 'My Records',
  active: 'Active Evacuations',
  'red-wait': 'RED Awaiting Pickup',
  handover: 'Handover Pending',
  reassess: 'Reassessment Due',
};

const EMPTY: Record<RecordsView, string> = {
  mine: 'You have not recorded any casualties yet.',
  active: 'No active evacuations.',
  'red-wait': 'No RED casualty is waiting too long for pickup.',
  handover: 'No handover is pending.',
  reassess: 'No casualty is due for reassessment.',
};

const FILTERS: { value: RecordsFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'handed-over', label: 'Handed over' },
  { value: 'deleted', label: 'Deleted' },
];

/** Matches ID, name, unit or COY. */
export function matchesQuery(row: CasualtySummary, query: string): boolean {
  const q = query.trim().toLowerCase();
  return (
    !q ||
    [row.casualtyId, row.name, row.unit, row.company].some(
      v => !!v && v.toLowerCase().includes(q),
    )
  );
}

export function RecordsListScreen({
  view,
  userId,
  initial,
  onBack,
  onOpenRecord,
  onContinue,
}: RecordsListScreenProps) {
  const { width } = useWindowDimensions();
  const { data, now } = useLiveDashboard();
  const [query, setQuery] = useState(initial?.query ?? '');
  const [filter, setFilter] = useState<RecordsFilter>(initial?.filter ?? 'all');
  const [limit, setLimit] = useState(PAGE);

  const groups = useMemo((): Record<RecordsFilter, CasualtySummary[]> => {
    const casualties = data?.casualties ?? [];
    const mine = recordsBy(casualties, userId);
    const active = activeEvacuationsBy(casualties, userId);
    return {
      all: mine,
      active,
      'handed-over': mine.filter(c => !active.includes(c)),
      deleted: recordsBy(data?.deleted ?? [], userId),
    };
  }, [data, userId]);

  const rows =
    view === 'mine'
      ? groups[filter]
      : view === 'active'
      ? groups.active
      : (data?.casualties ?? []).filter(c => ALERT_FILTERS[view](c, now));
  const found = rows.filter(r => matchesQuery(r, query));
  const shown = found.slice(0, limit);
  const open = (row: CasualtySummary) => onOpenRecord(row, { query, filter });
  const emptyText = query.trim()
    ? `Nothing matches “${query.trim()}”.`
    : view === 'mine' && filter !== 'all'
    ? 'No records here.'
    : EMPTY[view];

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <AppHeader
        eyebrow={`${APP_BRAND} · RECORDS`}
        title={TITLE[view]}
        onBack={onBack}
      />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.card}>
          <FormField
            label="Search records"
            value={query}
            onChangeText={text => {
              setQuery(text);
              setLimit(PAGE);
            }}
            placeholder="Casualty ID, name, unit or COY"
            autoCorrect={false}
            autoCapitalize="none"
            leading={
              <Icon name="search" size={20} color={colors.textSecondary} />
            }
            trailing={
              query ? (
                <Pressable
                  onPress={() => setQuery('')}
                  accessibilityRole="button"
                  accessibilityLabel="Clear search"
                  style={styles.clear}
                >
                  <Icon name="x" size={18} color={colors.textSecondary} />
                </Pressable>
              ) : undefined
            }
          />
          {view === 'mine' ? (
            <View style={styles.filters}>
              <PillToggle<RecordsFilter>
                label="Show"
                value={filter}
                onChange={next => {
                  setFilter(next);
                  setLimit(PAGE);
                }}
                options={FILTERS.map(f => ({
                  value: f.value,
                  label: `${f.label} (${groups[f.value].length})`,
                }))}
              />
            </View>
          ) : null}
        </View>

        <View style={styles.card}>
          {data === null ? (
            <Text style={styles.meta}>Loading…</Text>
          ) : (
            <>
              <Text style={styles.meta} accessibilityLiveRegion="polite">
                {`${found.length} ${found.length === 1 ? 'record' : 'records'}${
                  found.length > shown.length
                    ? ` · showing ${shown.length}`
                    : ''
                }`}
              </Text>
              {view === 'active' ? (
                <EvacuationRows
                  rows={shown}
                  onOpen={open}
                  onContinue={row =>
                    row.assessmentId ? onContinue(row.assessmentId) : open(row)
                  }
                  emptyText={emptyText}
                />
              ) : (
                <RecentRecordRows
                  rows={shown}
                  now={now}
                  compact={width < COMPACT_BELOW}
                  onOpen={open}
                  emptyText={emptyText}
                />
              )}
              {found.length > shown.length ? (
                <SecondaryButton
                  title="Show more"
                  onPress={() => setLimit(n => n + PAGE)}
                />
              ) : null}
            </>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.background },
  scroll: { flex: 1, backgroundColor: '#F3F5F8' },
  content: { padding: spacing.lg, gap: spacing.lg },
  card: {
    gap: spacing.md,
    padding: spacing.lg,
    borderRadius: radius.lg + 4,
    borderWidth: layout.borderWidth,
    borderColor: colors.divider,
    backgroundColor: colors.background,
  },
  filters: { alignItems: 'flex-start' },
  meta: { ...typography.caption, color: colors.textSecondary },
  clear: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
