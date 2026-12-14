/**
 * The saved forms of one evacuation, section by section as on the tablet.
 * Anything the medic left blank reads "Not recorded"; nothing is inferred.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { BodyChart } from "@/components/records/body-chart";
import { TriageBadge } from "@/components/records/badges";
import { DefinitionGrid, Panel } from "@/components/ui/layout";
import {
  MARCH_ITEMS,
  type Assessment,
  type Evacuation,
  type Handover,
  type Interventions,
  type TriageCategory,
} from "@/lib/clinical/forms";
import type { SoldierRecord } from "@/lib/domain/types";
import { BLOOD_GROUP_OPTIONS, RH_OPTIONS, SEX_OPTIONS } from "@/lib/domain/validation";
import { formatDate, formatDateTime } from "@/lib/format";
import type { Casualty, NameOf, SyncedForm } from "@/lib/services/casualty-record-service";

type Items = Parameters<typeof DefinitionGrid>[0]["items"];

const yesNo = (v: boolean | null) => (v === null ? null : v ? "Yes" : "No");
const withUnit = (v: number | null, unit: string) => (v === null ? null : `${v} ${unit}`);
const when = (iso: string | null) => (iso ? formatDateTime(iso) : null);
const badge = (c: TriageCategory | null) => (c ? <TriageBadge category={c} /> : null);

/** A form not received yet says so, instead of showing an empty section. */
function FormPanel<T>({
  title,
  form,
  nameOf,
  children,
}: {
  title: string;
  form: SyncedForm<T> | null;
  nameOf: NameOf;
  children: (data: T) => ReactNode;
}) {
  if (!form) {
    return (
      <Panel title={title}>
        <p className="px-5 py-4 text-sm text-muted">No entry received for this step.</p>
      </Panel>
    );
  }
  return (
    <Panel
      title={title}
      footer={
        <>
          Recorded {formatDateTime(form.recordedAt)} by {nameOf(form.recordedBy)}
          {form.editedAt ? ` · corrected ${formatDateTime(form.editedAt)} by ${nameOf(form.editedBy)}` : ""}
        </>
      }
    >
      {children(form.data)}
    </Panel>
  );
}

function Section({ title, items, children }: { title: string; items?: Items; children?: ReactNode }) {
  return (
    <div className="border-b border-line last:border-b-0">
      <h3 className="px-5 pt-3.5 text-[13px] font-semibold text-brand">{title}</h3>
      {items ? <DefinitionGrid items={items} /> : null}
      {children}
    </div>
  );
}

/* --------------------------------- Casualty --------------------------------- */

const optionLabel = (options: Record<string, string>, value: string) =>
  Object.hasOwn(options, value) ? options[value] : value;

function blood(group: string, rh: string) {
  if (!group || group === "UNKNOWN") return null;
  return [optionLabel(BLOOD_GROUP_OPTIONS, group), rh && rh !== "UNKNOWN" ? optionLabel(RH_OPTIONS, rh) : ""]
    .filter(Boolean)
    .join(" ");
}

const sexLabel = (sex: string) => (!sex || sex === "NOT_RECORDED" ? null : optionLabel(SEX_OPTIONS, sex));

function soldierItems(p: SoldierRecord, unit: string): Items {
  return [
    {
      label: "Name",
      value: (
        <Link href={`/personnel/${p.id}`} className="font-medium text-brand hover:underline">
          {p.fullName}
        </Link>
      ),
    },
    { label: "Personnel ID", value: p.displayId, mono: true },
    { label: "Rank", value: p.rank },
    { label: "Unit", value: unit },
    { label: "Service number", value: p.serviceNumber, mono: true },
    { label: "Date of birth", value: p.soldier.dateOfBirth ? formatDate(p.soldier.dateOfBirth) : null },
    { label: "Sex", value: sexLabel(p.soldier.sex) },
    { label: "Blood group", value: blood(p.soldier.bloodGroup, p.soldier.rhFactor) },
  ];
}

export function CasualtyPanel({ casualty, unit, nameOf }: { casualty: Casualty; unit: string; nameOf: NameOf }) {
  if (casualty.person) {
    return (
      <Panel title="Casualty" footer="Identified as a soldier registered on this dashboard.">
        <DefinitionGrid items={soldierItems(casualty.person, unit)} />
      </Panel>
    );
  }
  const reg = casualty.registration;
  const r = reg?.data;
  return (
    <Panel
      title="Casualty"
      footer={
        reg
          ? `Registered by hand on a tablet, not verified · ${formatDateTime(reg.recordedAt)} by ${nameOf(reg.recordedBy)}`
          : "Not found in this dashboard’s personnel directory."
      }
    >
      <DefinitionGrid
        items={[
          { label: "Name", value: casualty.name ?? "Unidentified casualty" },
          { label: "Casualty ID", value: casualty.displayId, mono: true },
          { label: "Rank", value: casualty.rank },
          { label: "Unit", value: unit },
          { label: "Age", value: r && r.age !== null ? `${r.age} years` : null },
          { label: "Sex", value: sexLabel(r?.sex ?? "") },
          { label: "Blood group", value: blood(r?.bloodGroup ?? "", r?.rhFactor ?? "") },
          { label: "Treating doctor", value: r?.treatingDoctor },
          ...(r?.scannedPatientId ? [{ label: "Wristband scanned", value: r.scannedPatientId, mono: true }] : []),
          ...(r?.enteredId ? [{ label: "ID typed by the medic", value: r.enteredId, mono: true }] : []),
        ]}
      />
    </Panel>
  );
}

/* ---------------------------------- Forms ---------------------------------- */

export function AssessmentPanel({ form, nameOf }: { form: SyncedForm<Assessment> | null; nameOf: NameOf }) {
  return (
    <FormPanel title="Casualty assessment" form={form} nameOf={nameOf}>
      {a => (
        <>
          <Section
            title="Incident details"
            items={[
              { label: "Conscious and able to provide details", value: yesNo(a.conscious) },
              { label: "Treating doctor", value: a.treatingDoctor },
              {
                label: "Date and time of injury",
                value: when(a.occurredAt) ?? (a.injuryTime ? `${a.injuryTime} (date not recorded)` : null),
              },
              { label: "Number of injuries", value: a.injuryCount },
              { label: "Mechanism of injury (MOI)", value: a.mechanisms.join(", "), wide: true },
              ...(a.unknownDetails
                ? [{ label: "What is known about the injury", value: a.unknownDetails, wide: true }]
                : []),
              { label: "Initial casualty status", value: badge(a.status) },
            ]}
          />
          <Section
            title="MARCH assessment"
            items={[
              ...MARCH_ITEMS.map(m => ({
                label: `${m.key} – ${m.label}`,
                value: a.march.includes(m.key) ? "Ticked" : "Not ticked",
              })),
              { label: "Additional injury", value: a.additionalInjury, wide: true },
            ]}
          />
          <Section
            title="Vitals"
            items={[
              { label: "HR", value: withUnit(a.hr, "bpm") },
              { label: "RR", value: withUnit(a.rr, "/min") },
              { label: "BP", value: a.bp && `${a.bp} mmHg` },
              { label: "SpO₂", value: a.spo2 === null ? null : `${a.spo2}%` },
              { label: "Temperature", value: a.temperature },
              { label: "S/E (systemic examination)", value: a.systemicExam },
              ...(a.systemicExamRecordable
                ? [
                    { label: "RS (respiratory)", value: a.rs },
                    { label: "CVS (cardiovascular)", value: a.cvs },
                    { label: "P/A (per abdomen)", value: a.pa },
                    { label: "CNS (nervous system)", value: a.cns },
                  ]
                : []),
            ]}
          />
          <Section title="Additional information" items={[{ label: "Details", value: a.additionalInfo, wide: true }]} />
        </>
      )}
    </FormPanel>
  );
}

export function InterventionsPanel({ form, nameOf }: { form: SyncedForm<Interventions> | null; nameOf: NameOf }) {
  return (
    <FormPanel title="Interventions & triage" form={form} nameOf={nameOf}>
      {i => (
        <>
          <Section
            title="Initial interventions"
            items={[
              { label: "Massive bleeding control performed", value: yesNo(i.bleedingControl) },
              ...(i.bleedingMethods.length ? [{ label: "Method", value: i.bleedingMethods.join(", ") }] : []),
              ...i.tourniquetTimes.map((at, n) => ({
                label: `Tourniquet${i.tourniquetTimes.length > 1 ? ` ${n + 1}` : ""} — time of application`,
                value: at,
              })),
              { label: "Airway intervention performed", value: yesNo(i.airway) },
              { label: "Breathing supported", value: yesNo(i.breathing) },
              { label: "Splinting performed", value: yesNo(i.splinting) },
              { label: "O₂ administered", value: i.oxygen },
              { label: "Any medication given", value: yesNo(i.medicationGiven) },
              ...i.medications.map((m, n) => ({
                label: `Medicine ${n + 1}`,
                value: [m.name, m.dose, m.times.length ? `at ${m.times.join(", ")}` : ""].filter(Boolean).join(" · "),
              })),
            ]}
          />
          <Section
            title="Casualty condition (triage)"
            items={[
              { label: "Triage priority", value: badge(i.triage) },
              { label: "Provisional diagnosis", value: i.provisionalDiagnosis },
            ]}
          >
            <BodyChart marks={i.injuryLocations} />
          </Section>
          <Section title="Additional remarks" items={[{ label: "Remarks", value: i.remarks, wide: true }]} />
        </>
      )}
    </FormPanel>
  );
}

export function HandoverPanel({ form, nameOf }: { form: SyncedForm<Handover> | null; nameOf: NameOf }) {
  return (
    <FormPanel title="Handover details" form={form} nameOf={nameOf}>
      {h => (
        <>
          <Section
            title="Handover"
            items={[
              { label: "Place of initiation", value: h.place },
              { label: "Date and time of initiation", value: when(h.initiatedAt) },
              { label: "Next course of action", value: h.nextAction, wide: true },
            ]}
          />
          <Section
            title="Receiving medical officer"
            items={[
              { label: "Name", value: h.officer.fullName },
              {
                label: "How entered",
                value: h.officer.typedByHand ? "Typed by hand — not verified" : "Picked from the staff list",
              },
              { label: "Rank", value: h.officer.rank },
              { label: "Designation", value: h.officer.designation },
              { label: "Role", value: h.officer.role },
              { label: "Personnel ID", value: h.officer.displayId, mono: true },
              { label: "Unit / facility", value: h.officer.unit },
              { label: "Contact phone", value: h.officer.contactPhone },
            ]}
          />
        </>
      )}
    </FormPanel>
  );
}

export function EvacuationPanel({ form, nameOf }: { form: SyncedForm<Evacuation> | null; nameOf: NameOf }) {
  return (
    <FormPanel title="Prepare evacuation" form={form} nameOf={nameOf}>
      {e => (
        <DefinitionGrid
          items={[
            { label: "Evacuation procedure", value: e.procedure },
            { label: e.stays ? "Decided" : "Evacuated", value: when(e.evacuatedAt) },
            ...(e.toHospital
              ? [
                  { label: "Hospital", value: e.hospital },
                  { label: "Hospital name / notes", value: e.destinationNote },
                ]
              : []),
            { label: "Assisted by medical officer (MO)", value: yesNo(e.assistedByMo) },
            { label: "Assisted by nursing assistant (NA)", value: yesNo(e.assistedByNa) },
            { label: e.stays ? "Patient condition" : "Patient condition during evacuation", value: badge(e.condition) },
            ...(e.stays ? [] : [{ label: "Mode of evacuation", value: e.mode }]),
            { label: "Condition notes", value: e.conditionNotes, wide: true },
          ]}
        />
      )}
    </FormPanel>
  );
}
