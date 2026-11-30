/**
 * "Hold the patient card to the tablet" — one sheet for every card tap:
 *
 *   read   identify the patient by card and copy earlier teams' records here
 *   write  save this tablet's saved steps onto the card (mid-way or at handover)
 *
 * With NFC on the tablet it listens for a real card. Without NFC (emulator)
 * it runs in DEMO mode: simulated cards kept on this tablet, "tapped" with a
 * button, going through the same card commands and checks.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  readCard,
  saveToCard,
  cardKeysFor,
  type CardReadOutcome,
  type SaveToCardOutcome,
} from '../services/card/cardFlow';
import { MAX_RECORDS } from '../services/card/cardLayout';
import { CardSessionError } from '../services/card/cardSession';
import { getActiveIdentityDirectory } from '../services/identity/provisioningStore';
import {
  getDemoNfcReader,
  type DemoCardInfo,
  type DemoNfcReader,
} from '../services/nfc/demoCards';
import {
  getNativeNfcReader,
  openNfcSettings,
  type NfcReader,
  type NfcState,
  type TappedCard,
} from '../services/nfc/nfcReader';
import { describeFailure } from '../services/qr/identificationMessages';
import type { Facility } from '../services/sync/protocol';
import { colors, radius, spacing, typography } from '../theme/tokens';
import { Icon } from './Icon';
import { PrimaryButton } from './PrimaryButton';
import { SecondaryButton } from './SecondaryButton';

export type CardTapPurpose =
  | { kind: 'read' }
  | {
      kind: 'write';
      assessmentId: string;
      patientKeys: string[];
      patientLabel: string;
      /** True at handover; false for "save what we have so far". */
      handover: boolean;
    };

interface CardTapSheetProps {
  visible: boolean;
  purpose: CardTapPurpose;
  medicId: string;
  facility: Facility;
  onClose: () => void;
  /** Read: a verified patient card (the sheet closes itself). */
  onRead?: (outcome: CardReadOutcome) => void;
  onWritten?: (outcome: SaveToCardOutcome) => void;
  /** Injected in tests. */
  nativeReader?: NfcReader;
  demoReader?: DemoNfcReader;
}

type Phase =
  | { kind: 'checking' }
  | { kind: 'nfc-off' }
  | { kind: 'waiting' }
  | { kind: 'working' }
  | { kind: 'written'; outcome: SaveToCardOutcome }
  | { kind: 'error'; title: string; message: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Patient cards exist only for enrolled soldiers (a patient UUID among the keys). */
export function canHaveCard(patientKeys: readonly string[]): boolean {
  return patientKeys.some(k => UUID.test(k));
}

function errorText(e: unknown): { title: string; message: string } {
  if (e instanceof CardSessionError) {
    const titles: Partial<Record<CardSessionError['code'], string>> = {
      NOT_CASEVAC: 'Not a patient card',
      WRONG_KEYS: 'Card cannot be opened',
      WRONG_PATIENT: 'Different patient’s card',
      WITHDRAWN: 'Card withdrawn',
      CARD_FULL: 'Card is full',
      TAG_LOST: 'Card moved away',
      VERIFY_FAILED: 'Write not confirmed',
      NO_CARD_KEYS: 'No card keys on this tablet',
      NO_UNIT_KEY: 'No unit key on this tablet',
      NOTHING_TO_WRITE: 'Nothing to save yet',
    };
    return { title: titles[e.code] ?? 'Card error', message: e.message };
  }
  return {
    title: 'Card error',
    message: 'Something went wrong with the card. Hold it still and try again.',
  };
}

export function CardTapSheet({
  visible,
  purpose,
  medicId,
  facility,
  onClose,
  onRead,
  onWritten,
  nativeReader,
  demoReader,
}: CardTapSheetProps) {
  const native = nativeReader ?? getNativeNfcReader();
  const demo = demoReader ?? getDemoNfcReader();
  const [phase, setPhase] = useState<Phase>({ kind: 'checking' });
  const [demoMode, setDemoMode] = useState(false);
  const [demoCards, setDemoCards] = useState<DemoCardInfo[]>([]);
  const [making, setMaking] = useState(false);
  const busy = useRef(false);
  const latest = useRef({ purpose, medicId, facility, onRead, onWritten });
  latest.current = { purpose, medicId, facility, onRead, onWritten };

  const patientId =
    purpose.kind === 'write'
      ? purpose.patientKeys.find(k => UUID.test(k)) ?? null
      : null;

  const refreshDemoCards = useCallback(async () => {
    const all = await demo.cards.list();
    setDemoCards(
      patientId
        ? all.filter(c => c.patientId.toLowerCase() === patientId.toLowerCase())
        : all,
    );
  }, [demo, patientId]);

  const handleCard = useCallback(async (card: TappedCard) => {
    if (busy.current) {
      return;
    }
    busy.current = true;
    setPhase({ kind: 'working' });
    const { purpose: p, medicId: medic, facility: f } = latest.current;
    try {
      if (p.kind === 'read') {
        const outcome = await readCard(card, medic);
        const id = outcome.read.identification;
        if (!id.ok) {
          setPhase({ kind: 'error', ...describeFailure(id) });
        } else if (outcome.read.withdrawn) {
          setPhase({
            kind: 'error',
            title: 'Card withdrawn',
            message:
              'The dashboard withdrew this card (lost or replaced). Identify the patient another way.',
          });
        } else {
          latest.current.onRead?.(outcome);
          return;
        }
      } else {
        const outcome = await saveToCard(card, {
          assessmentId: p.assessmentId,
          patientKeys: p.patientKeys,
          patientLabel: p.patientLabel,
          facility: f,
          medicId: medic,
          handover: p.handover,
        });
        setPhase({ kind: 'written', outcome });
        latest.current.onWritten?.(outcome);
      }
    } catch (e) {
      setPhase({ kind: 'error', ...errorText(e) });
    } finally {
      busy.current = false;
    }
  }, []);

  // Start listening when shown; stop when hidden.
  useEffect(() => {
    if (!visible) {
      return;
    }
    let cancelled = false;
    let reader: NfcReader | null = null;
    setPhase({ kind: 'checking' });
    (async () => {
      const state: NfcState = await native.state();
      if (cancelled) {
        return;
      }
      if (state === 'READY') {
        reader = native;
        setDemoMode(false);
      } else if (state === 'DISABLED') {
        setDemoMode(false);
        setPhase({ kind: 'nfc-off' });
        return;
      } else {
        reader = demo;
        setDemoMode(true);
        await refreshDemoCards();
      }
      await reader.start(c => {
        handleCard(c).catch(() => undefined);
      });
      if (!cancelled) {
        setPhase({ kind: 'waiting' });
      }
    })().catch(() => setPhase({ kind: 'error', ...errorText(null) }));
    return () => {
      cancelled = true;
      reader?.stop().catch(() => undefined);
    };
  }, [visible, native, demo, handleCard, refreshDemoCards]);

  const makeDemoCard = async () => {
    if (!patientId || purpose.kind !== 'write') {
      return;
    }
    setMaking(true);
    try {
      const payload =
        await getActiveIdentityDirectory().activeCredentialPayload?.(patientId);
      const keys = cardKeysFor(true);
      if (!payload || !keys) {
        setPhase({
          kind: 'error',
          title: 'Cannot make a demo card',
          message:
            'This tablet has no signed card data for this patient. Sign in online once with a dashboard medic login (demo logins have none), then try again.',
        });
        return;
      }
      await demo.cards.create(patientId, purpose.patientLabel, payload, keys);
      await refreshDemoCards();
    } finally {
      setMaking(false);
    }
  };

  const retry = () => setPhase({ kind: 'waiting' });
  const title =
    purpose.kind === 'read'
      ? 'Tap patient card'
      : purpose.handover
      ? 'Write to patient card'
      : 'Save to patient card';

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <View style={styles.sheet} accessibilityViewIsModal>
          <View style={styles.header}>
            <Icon name="nfc" size={26} color={colors.primary} />
            <Text style={styles.title} accessibilityRole="header">
              {title}
            </Text>
            {demoMode ? (
              <View style={styles.demoChip}>
                <Text style={styles.demoChipText}>DEMO CARD</Text>
              </View>
            ) : null}
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Close"
              hitSlop={8}
              style={styles.close}
            >
              <Icon name="x" size={22} color={colors.textSecondary} />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.body}>
            {phase.kind === 'checking' || phase.kind === 'working' ? (
              <View style={styles.center}>
                <ActivityIndicator size="large" color={colors.primary} />
                <Text style={styles.lead}>
                  {phase.kind === 'checking'
                    ? 'Starting NFC…'
                    : purpose.kind === 'read'
                    ? 'Reading the card — keep it still…'
                    : 'Writing to the card — keep it still…'}
                </Text>
              </View>
            ) : null}

            {phase.kind === 'nfc-off' ? (
              <View style={styles.gap}>
                <Text style={styles.lead}>
                  NFC is switched off on this tablet.
                </Text>
                <PrimaryButton
                  title="Open NFC settings"
                  onPress={openNfcSettings}
                />
              </View>
            ) : null}

            {phase.kind === 'waiting' && !demoMode ? (
              <View style={styles.center}>
                <View style={styles.target}>
                  <Icon
                    name="nfc"
                    size={56}
                    color={colors.primary}
                    strokeWidth={1.6}
                  />
                </View>
                <Text style={styles.lead}>
                  Hold the patient card flat against the back of the tablet.
                </Text>
                <Text style={styles.hint}>
                  {purpose.kind === 'read'
                    ? 'The card is checked like the wristband QR. Earlier teams’ records come onto this tablet.'
                    : 'Only new records are added. Nothing already on the card is changed.'}
                </Text>
              </View>
            ) : null}

            {phase.kind === 'waiting' && demoMode ? (
              <View style={styles.gap}>
                <Text style={styles.hint}>
                  This tablet has no NFC, so simulated demo cards are used. They
                  go through the same card commands and checks as a real card,
                  but live only on this tablet.
                </Text>
                {purpose.kind === 'write' && !patientId ? (
                  <Text style={styles.lead}>
                    This casualty has a temporary ID, so no patient card was
                    issued. Hand over by QR or Bluetooth instead.
                  </Text>
                ) : demoCards.length === 0 ? (
                  <Text style={styles.lead}>
                    {purpose.kind === 'write'
                      ? 'No demo card for this patient yet.'
                      : 'No demo cards yet. Open a patient and use “Save to card” to make one.'}
                  </Text>
                ) : (
                  demoCards.map(c => (
                    <View key={c.uidHex} style={styles.demoCard}>
                      <View style={styles.demoCardText}>
                        <Text style={styles.demoLabel}>{c.label}</Text>
                        <Text style={styles.demoUid}>Card {c.uidHex}</Text>
                      </View>
                      <SecondaryButton
                        title="Tap this card"
                        icon={
                          <Icon name="nfc" size={20} color={colors.primary} />
                        }
                        onPress={() => {
                          demo.tap(c.uidHex).catch(() => undefined);
                        }}
                      />
                    </View>
                  ))
                )}
                {purpose.kind === 'write' &&
                patientId &&
                demoCards.length === 0 ? (
                  <PrimaryButton
                    title="Make demo card for this patient"
                    loading={making}
                    onPress={() => {
                      makeDemoCard().catch(() => setMaking(false));
                    }}
                  />
                ) : null}
              </View>
            ) : null}

            {phase.kind === 'written' ? (
              <View style={styles.gap}>
                <View style={styles.success}>
                  <Icon name="check" size={24} color={colors.success} />
                  <Text style={styles.successText}>
                    {phase.outcome.written === 0
                      ? 'The card already has everything saved on this tablet.'
                      : `Saved to card: ${phase.outcome.written} new ${
                          phase.outcome.written === 1 ? 'record' : 'records'
                        }, checked by reading back.`}
                  </Text>
                </View>
                <Text style={styles.hint}>
                  Card space used: {phase.outcome.recordsUsed} of {MAX_RECORDS}.
                  {phase.outcome.imported && phase.outcome.imported.imported > 0
                    ? ` ${phase.outcome.imported.imported} earlier ${
                        phase.outcome.imported.imported === 1
                          ? 'record'
                          : 'records'
                      } from the card were added to this tablet.`
                    : ''}
                </Text>
                <PrimaryButton title="Done" onPress={onClose} />
              </View>
            ) : null}

            {phase.kind === 'error' ? (
              <View style={styles.gap}>
                <View style={styles.error} accessibilityRole="alert">
                  <Text style={styles.errorTitle}>{phase.title}</Text>
                  <Text style={styles.errorText}>{phase.message}</Text>
                </View>
                <PrimaryButton title="Try again" onPress={retry} />
                <SecondaryButton title="Close" onPress={onClose} />
              </View>
            ) : null}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(16, 24, 32, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  sheet: {
    width: '100%',
    maxWidth: 560,
    maxHeight: '90%',
    backgroundColor: colors.background,
    borderRadius: radius.lg,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.divider,
  },
  title: { ...typography.heading, color: colors.textPrimary, flex: 1 },
  close: { padding: spacing.xs },
  demoChip: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.sm,
    backgroundColor: colors.warningSurface,
    borderWidth: 1,
    borderColor: colors.warningBorder,
  },
  demoChipText: {
    ...typography.helper,
    fontWeight: '700',
    color: colors.warning,
  },
  body: { padding: spacing.lg },
  center: {
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.lg,
  },
  gap: { gap: spacing.md },
  target: {
    width: 112,
    height: 112,
    borderRadius: 56,
    backgroundColor: colors.primarySurface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lead: { ...typography.body, color: colors.textPrimary, textAlign: 'center' },
  hint: {
    ...typography.caption,
    color: colors.textSecondary,
    textAlign: 'center',
  },
  demoCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  demoCardText: { flex: 1 },
  demoLabel: {
    ...typography.label,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  demoUid: { ...typography.helper, color: colors.textSecondary },
  success: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.successSurface,
    borderWidth: 1,
    borderColor: colors.successBorder,
  },
  successText: { ...typography.body, color: colors.success, flex: 1 },
  error: {
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.errorSurface,
    borderWidth: 1,
    borderColor: colors.errorBorder,
    gap: spacing.xs,
  },
  errorTitle: { ...typography.label, fontWeight: '700', color: colors.error },
  errorText: { ...typography.bodySmall, color: colors.textPrimary },
});
