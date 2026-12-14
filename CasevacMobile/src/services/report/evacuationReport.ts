/**
 * Evacuation report (client screen 10, "Generate report").
 *
 * The same content as the on-screen "Summary of total evacuation"
 * (HistoryReportScreen), laid out for A4 paper. Android's print screen then
 * prints it or saves it as a PDF (printReport.ts). Built on the tablet from
 * the saved records only — works offline, changes nothing, and never invents
 * values: anything not recorded reads "Not recorded".
 */
import { APP_BRAND, APP_FULL_NAME } from '../../brand';
import { FIGURE_PATHS } from '../../components/bodyChart/figurePaths';
import { TRIAGE_SHORT } from '../../components/dashboard';
import { triage, triageTint } from '../../theme/tokens';
import type { TriageCategory } from '../../types';
import { ageFrom, formatDateTime } from '../../utils/format';
import { doctorLabel } from '../account/doctorList';
import {
  MARCH_ITEMS,
  formatTemperature,
  formatTime12,
  getAssessmentStore,
  toTimeValue,
  type InitialAssessment,
} from '../evacuation/assessment';
import type { RecordEdit } from '../evacuation/audit';
import {
  HOSPITAL_LABEL,
  MODE_LABEL,
  PROCEDURE_LABEL,
  asksHospital,
  getEvacuationStore,
  procedureAction,
  staysAtUnit,
  type EvacuationRecord,
} from '../evacuation/evacuation';
import {
  NEXT_ACTION_LABEL,
  PLACE_MEANING,
  getHandoverStore,
  type HandoverRecord,
} from '../evacuation/handover';
import {
  FIGURE_FRAME,
  injuryLine,
  markPosition,
  type BodyView,
} from '../evacuation/injuryLocations';
import {
  TRIAGE_PRIORITY,
  getInterventionsStore,
  type InterventionsRecord,
} from '../evacuation/interventions';
import { getTransferLog, type SentTransfer } from '../transfer/transferLog';

export interface ReportData {
  patient: { name: string | null; idLabel: string; id: string };
  assessment: InitialAssessment;
  interventions: InterventionsRecord | null;
  handover: HandoverRecord | null;
  evacuation: EvacuationRecord | null;
  transfer: SentTransfer | null;
  /** The medic making the report, e.g. "Cpl. R. Demo (MED-DEMO-01)". */
  generatedBy: string;
  generatedAt: string;
}

/** Everything saved about one evacuation; null if it is not on this tablet. */
export async function loadReportData(
  assessmentId: string,
  patient: ReportData['patient'],
  generatedBy: string,
): Promise<ReportData | null> {
  const assessment = await getAssessmentStore().get(assessmentId);
  if (!assessment) {
    return null;
  }
  const [interventions, handover, evacuation, transfer] = await Promise.all([
    getInterventionsStore().findByAssessment(assessmentId),
    getHandoverStore().findByAssessment(assessmentId),
    getEvacuationStore().findByAssessment(assessmentId),
    getTransferLog().latestFor(assessmentId),
  ]);
  return {
    patient,
    assessment,
    interventions,
    handover,
    evacuation,
    transfer: transfer ?? null,
    generatedBy,
    generatedAt: new Date().toISOString(),
  };
}

/* --------------------------------- Pieces --------------------------------- */

const NOT_RECORDED = 'Not recorded';

/** Typed text goes into the page as text, never as markup. */
const esc = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Ready-made markup, as opposed to text that still has to be escaped. */
interface Markup {
  html: string;
}

const pill = (c: TriageCategory): Markup => {
  const t = triageTint[c];
  return {
    html:
      `<span class="pill" style="background:${t.surface};border-color:${t.border};color:${t.text}">` +
      `<i style="background:${triage[c].fill}"></i>${triage[c].label} · ${esc(
        TRIAGE_SHORT[c],
      )}</span>`,
  };
};

const row = (label: string, value: string | Markup) => {
  const cell =
    typeof value === 'string'
      ? `<td${value === NOT_RECORDED ? ' class="none"' : ''}>${esc(value)}</td>`
      : `<td>${value.html}</td>`;
  return `<tr><th>${esc(label)}</th>${cell}</tr>`;
};

const section = (letter: string, title: string, rows: string, extra = '') =>
  `<section><h3><b>${letter}</b>${esc(title)}</h3>` +
  `${rows ? `<table>${rows}</table>` : ''}${extra}</section>`;

const part = (
  title: string,
  r: { recordedAt: string; recordedBy: string } & RecordEdit,
) =>
  `<h2>${esc(title)}</h2><p class="meta">Recorded ${esc(
    formatDateTime(r.recordedAt),
  )} by ${esc(r.recordedBy)}${
    r.editedAt
      ? ` · corrected ${esc(formatDateTime(r.editedAt))} by ${esc(
          r.editedBy ?? '',
        )}`
      : ''
  }</p>`;

const note = (text: string) => `<p class="note">${esc(text)}</p>`;

const withUnit = (value: number | null, unit: string) =>
  value === null ? NOT_RECORDED : `${value} ${unit}`;

const yesNo = (v: boolean | null) =>
  v === null ? NOT_RECORDED : v ? 'Yes' : 'No';

/* ---------------------------------- Parts ---------------------------------- */

function assessmentPart(a: InitialAssessment): string {
  const { occurredAt, injuryTime } = a.incident;
  const v = a.vitals;
  const separateInjuryTime =
    occurredAt && injuryTime && injuryTime !== toTimeValue(new Date(occurredAt))
      ? injuryTime
      : null;
  return [
    part('Casualty Assessment', a),
    '<table>',
    a.patientUnit !== undefined
      ? row('Unit', a.patientUnit || NOT_RECORDED)
      : '',
    row(
      'Treating doctor',
      a.treatingDoctor ? doctorLabel(a.treatingDoctor) : NOT_RECORDED,
    ),
    row('Conscious and able to provide details', a.conscious ? 'Yes' : 'No'),
    '</table>',
    section(
      'A',
      'Incident Details',
      [
        row(
          'Date and time of injury',
          occurredAt
            ? formatDateTime(occurredAt)
            : injuryTime
            ? `${formatTime12(injuryTime)} (date not recorded)`
            : NOT_RECORDED,
        ),
        separateInjuryTime
          ? row(
              'Time of injury (recorded separately)',
              formatTime12(separateInjuryTime),
            )
          : '',
        row(
          'Mechanism of injury (MOI)',
          a.incident.mechanisms.join(', ') || NOT_RECORDED,
        ),
        a.incident.unknownDetails
          ? row('What is known about the injury', a.incident.unknownDetails)
          : '',
        row(
          'Number of injuries',
          a.incident.injuryCount === null
            ? NOT_RECORDED
            : String(a.incident.injuryCount),
        ),
        row(
          'Initial casualty status',
          a.incident.status ? pill(a.incident.status) : NOT_RECORDED,
        ),
      ].join(''),
    ),
    section(
      'B',
      'MARCH Assessment',
      MARCH_ITEMS.map(item =>
        row(
          `${item.key} – ${item.label}`,
          a.march.checked.includes(item.key) ? 'Ticked' : 'Not ticked',
        ),
      ).join('') +
        row('Additional injury', a.march.additionalInjury || NOT_RECORDED),
    ),
    section(
      'C',
      'Vitals',
      [
        row('HR', withUnit(v.hr, 'bpm')),
        row('RR', withUnit(v.rr, '/min')),
        row('Temp', formatTemperature(v) ?? NOT_RECORDED),
        row(
          'BP',
          v.bpSys !== null && v.bpDia !== null
            ? `${v.bpSys}/${v.bpDia} mmHg`
            : NOT_RECORDED,
        ),
        row('SpO₂', v.spo2 === null ? NOT_RECORDED : `${v.spo2}%`),
        row(
          'S/E (systemic examination)',
          v.systemicExam === 'RECORDABLE'
            ? 'Recordable'
            : v.systemicExam === 'NOT_RECORDABLE'
            ? 'Not recordable'
            : NOT_RECORDED,
        ),
        ...(v.systemicExam === 'RECORDABLE'
          ? [
              row('RS (respiratory)', v.rs || NOT_RECORDED),
              row('CVS (cardiovascular)', v.cvs || NOT_RECORDED),
              row('P/A (per abdomen)', v.pa || NOT_RECORDED),
              row('CNS (nervous system)', v.cns || NOT_RECORDED),
            ]
          : []),
      ].join(''),
    ),
    section(
      'D',
      'Additional Information',
      row('Details', a.additionalInfo || NOT_RECORDED),
    ),
  ].join('');
}

/** Front and back figures with the numbered marks, and their meaning. */
function bodyChart(marks: readonly string[]): string {
  if (marks.length === 0) {
    return `<table>${row('Location of injury', NOT_RECORDED)}</table>`;
  }
  const figure = (view: BodyView) => {
    const pins = marks
      .map((text, i) => {
        const at = markPosition(text);
        return at && at.view === view
          ? `<g transform="translate(${at.x} ${at.y})" stroke="#C62828" stroke-width="6" stroke-linecap="round">` +
              '<path d="M-12-12 12 12M-12 12 12-12"/>' +
              '<circle cx="24" cy="-24" r="16" fill="#C62828" stroke="none"/>' +
              '<text x="24" y="-17" font-size="20" font-weight="700" fill="#fff" stroke="none" text-anchor="middle">' +
              `${i + 1}</text></g>`
          : '';
      })
      .join('');
    const [left, right, name] =
      view === 'F' ? ['R', 'L', 'Front'] : ['L', 'R', 'Back'];
    return (
      `<figure><svg viewBox="0 0 ${FIGURE_FRAME.width} ${FIGURE_FRAME.height}">` +
      `<path d="${FIGURE_PATHS[view].body}" fill="#fff"/>` +
      `<path d="${FIGURE_PATHS[view].lines}" fill="#161C22" fill-rule="evenodd"/>${pins}</svg>` +
      `<figcaption>${left} — ${name} — ${right}</figcaption></figure>`
    );
  };
  return (
    '<div class="chart"><p>Location of injury (R / L: the casualty’s own right / left)</p>' +
    `${figure('F')}${figure('B')}` +
    `<ol>${marks
      .map(m => `<li>${esc(injuryLine(m))}</li>`)
      .join('')}</ol></div>`
  );
}

const OXYGEN_LABEL = { YES: 'Yes', NO: 'No', NA: 'N/A' } as const;

function interventionsPart(
  r: InterventionsRecord,
  initialStatus: TriageCategory | null,
): string {
  const i = r.interventions;
  const t = r.triage;
  const tourniquets: (string | null)[] = !i.bleedingMethods.includes(
    'Tourniquet',
  )
    ? []
    : i.tourniquetTimes.length
    ? i.tourniquetTimes
    : [null];
  return [
    part('Interventions & Triage', r),
    section(
      'A',
      'Initial Interventions',
      [
        row('Massive bleeding control performed', yesNo(i.bleedingControl)),
        i.bleedingMethods.length
          ? row('Method', i.bleedingMethods.join(', '))
          : '',
        ...tourniquets.map((at, n) =>
          row(
            tourniquets.length > 1
              ? `Tourniquet ${n + 1} — time of application`
              : 'Tourniquet — time of application',
            at ? formatTime12(at) : NOT_RECORDED,
          ),
        ),
        row('Airway intervention performed', yesNo(i.airway)),
        row('Breathing supported', yesNo(i.breathing)),
        row('Splinting performed', yesNo(i.splinting)),
        row(
          'O₂ administered',
          i.oxygen ? OXYGEN_LABEL[i.oxygen] : NOT_RECORDED,
        ),
        row('Any medication given', yesNo(i.medicationGiven)),
        ...i.medications.map((m, n) =>
          row(
            `Medicine ${n + 1}`,
            [
              m.name,
              m.dose,
              m.times.length
                ? `at ${m.times.map(formatTime12).join(', ')}`
                : '',
            ]
              .filter(Boolean)
              .join(' · '),
          ),
        ),
      ].join(''),
    ),
    section(
      'B',
      'Casualty Condition (Triage)',
      row(`Triage priority ${TRIAGE_PRIORITY[t.category]}`, pill(t.category)) +
        (initialStatus && initialStatus !== t.category
          ? row('Status in the assessment', pill(initialStatus))
          : '') +
        row('Provisional diagnosis', t.provisionalDiagnosis || NOT_RECORDED),
      bodyChart(r.injuryLocations),
    ),
    section(
      'C',
      'Additional Remarks',
      row('Remarks', r.remarks || NOT_RECORDED),
    ),
  ].join('');
}

function handoverPart(h: HandoverRecord): string {
  const o = h.officer;
  const age = ageFrom(o.dateOfBirth);
  const detail = (label: string, value: string) =>
    row(label, value || NOT_RECORDED);
  return [
    part('Handover', h),
    section(
      'A',
      'Place of Initiation',
      row('Place', `${h.place} — ${PLACE_MEANING[h.place]}`),
    ),
    section(
      'B',
      'Date & Time of Initiation',
      row(
        'Initiated',
        h.initiatedAt ? formatDateTime(h.initiatedAt) : NOT_RECORDED,
      ),
    ),
    section(
      'C',
      'Details of Medical Officer',
      [
        row(
          'Name',
          `${o.fullName} (${
            o.source === 'MANUAL'
              ? 'Entered by hand — not verified'
              : 'From staff list'
          })`,
        ),
        detail('Rank', o.rank),
        detail('Designation', o.designation),
        detail('Role', o.roleLabel),
        detail('Age', age === null ? '' : `${age} years`),
        detail('Personnel ID', o.displayId),
        detail('Unit / facility', o.unit),
        detail('Contact phone', o.contactPhone),
      ].join(''),
    ),
    section(
      'D',
      'Next Course of Action',
      row(
        'Next course of action',
        h.nextAction === 'OTHER'
          ? `Other — ${h.nextActionOther}`
          : NEXT_ACTION_LABEL[h.nextAction],
      ),
    ),
  ].join('');
}

function evacuationPart(e: EvacuationRecord): string {
  const atRap = staysAtUnit(e.procedure);
  return [
    part('Evacuation', e),
    section(
      'A',
      'Evacuation Procedure',
      [
        row(
          'Next action',
          e.procedure ? PROCEDURE_LABEL[e.procedure] : NOT_RECORDED,
        ),
        asksHospital(e.procedure)
          ? row(
              'Hospital',
              e.hospital ? HOSPITAL_LABEL[e.hospital] : NOT_RECORDED,
            ) + row('Hospital name / notes', e.destinationNote || NOT_RECORDED)
          : '',
        e.procedure
          ? row('Selected action', procedureAction(e.procedure, e.hospital))
          : '',
      ].join(''),
    ),
    section(
      'B',
      atRap ? 'Date & Time of Decision' : 'Date & Time of Evacuation',
      row(
        atRap ? 'Decided' : 'Evacuated',
        e.evacuatedAt ? formatDateTime(e.evacuatedAt) : NOT_RECORDED,
      ),
    ),
    section(
      'C',
      'Assisted by Medical Officer (MO)',
      row('Assisted by MO', e.assistedByMo ? 'Yes' : 'No'),
    ),
    section(
      'D',
      'Assisted by Nursing Assistant (NA)',
      row('Assisted by NA', e.assistedByNa ? 'Yes' : 'No'),
    ),
    section(
      'E',
      atRap ? 'Patient Condition' : 'Patient Condition During Evacuation',
      row(
        `Triage priority ${TRIAGE_PRIORITY[e.condition]}`,
        pill(e.condition),
      ) + row('Condition notes', e.conditionNotes || NOT_RECORDED),
    ),
    atRap
      ? ''
      : section(
          'F',
          'Mode of Evacuation',
          row('Mode', e.mode ? MODE_LABEL[e.mode] : NOT_RECORDED),
        ),
  ].join('');
}

/** Only a receipt from the other tablet counts as received. */
function deliveryText(t: SentTransfer | null): string {
  if (!t) {
    return 'Not yet on the next team’s tablet';
  }
  if (t.status === 'SENT') {
    return 'Sent — not yet confirmed by the next team’s tablet';
  }
  const who = [t.receiverName, t.receiverId && `(${t.receiverId})`]
    .filter(Boolean)
    .join(' ');
  return `Received by ${who}${
    t.receivedAt ? ` · ${formatDateTime(t.receivedAt)}` : ''
  } · ${t.channel === 'QR' ? 'QR' : 'Bluetooth'}`;
}

/* ---------------------------------- Page ---------------------------------- */

const CSS = `
@page { size: A4; margin: 14mm; }
* { box-sizing: border-box; }
body { margin: 0; font: 10.5pt/1.4 sans-serif; color: #1c2630;
  -webkit-print-color-adjust: exact; print-color-adjust: exact; }
header { border-bottom: 2pt solid #0f1e3d; padding-bottom: 6pt; }
h1 { margin: 0; font-size: 17pt; color: #0f1e3d; }
header p, .meta { margin: 2pt 0 0; font-size: 9pt; color: #52606d; }
h2 { margin: 16pt 0 0; font-size: 13.5pt; color: #0f1e3d;
  break-after: avoid; page-break-after: avoid; }
h3 { margin: 10pt 0 3pt; font-size: 11pt;
  break-after: avoid; page-break-after: avoid; }
h3 b { margin-right: 6pt; color: #1d4ed8; }
.meta { break-after: avoid; page-break-after: avoid; }
table { width: 100%; margin-top: 6pt; border-collapse: collapse; }
h3 + table { margin-top: 0; }
tr { break-inside: avoid; page-break-inside: avoid; }
th, td { padding: 3.5pt 6pt; border: .5pt solid #cdd3db; text-align: left;
  vertical-align: top; overflow-wrap: anywhere; white-space: pre-wrap; }
th { width: 38%; font-weight: 400; color: #52606d; background: #f4f6f8; }
td { font-weight: 600; }
td.none { font-weight: 400; color: #52606d; }
.pill { display: inline-block; padding: 1pt 7pt; border: .75pt solid;
  border-radius: 9pt; font-weight: 700; }
.pill i { display: inline-block; width: 7pt; height: 7pt; margin-right: 4pt;
  border-radius: 50%; }
.chart { margin-top: 6pt; break-inside: avoid; page-break-inside: avoid; }
.chart p { margin: 0 0 4pt; color: #52606d; }
figure { display: inline-block; width: 46mm; margin: 0 8mm 0 0;
  text-align: center; }
figure svg { width: 46mm; height: 90mm; }
figcaption { font-size: 9pt; color: #52606d; }
ol { margin: 4pt 0 0; padding-left: 16pt; font-weight: 600; }
.note { margin: 12pt 0 0; padding: 6pt 8pt; border: .75pt solid #f3dc9a;
  background: #fef5dc; }
.deleted { margin: 10pt 0 0; padding: 8pt; border: 1.5pt solid #b42318;
  color: #b42318; font-weight: 700; }
footer { margin-top: 18pt; padding-top: 6pt; border-top: .5pt solid #cdd3db;
  font-size: 8.5pt; color: #52606d; }
`;

/** The whole report as one self-contained page (no scripts, no links). */
export function buildReportHtml(d: ReportData): string {
  const deleted = d.assessment.enteredInError;
  const name = d.patient.name ?? 'Unidentified casualty';
  const made = `Generated ${formatDateTime(d.generatedAt)} by ${d.generatedBy}`;
  return [
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
    `<title>${esc(reportName(d))}</title><style>${CSS}</style></head><body>`,
    `<header><h1>${APP_BRAND} — Casualty Evacuation Report</h1>`,
    `<p>${esc(APP_FULL_NAME)}</p><p>${esc(made)}</p></header>`,
    deleted
      ? `<p class="deleted">DELETED — ENTERED IN ERROR. Reason: ${esc(
          deleted.reason,
        )}. Do not use this record for care.</p>`
      : '',
    '<table>',
    row('Casualty', name),
    row(d.patient.idLabel, d.patient.id),
    row('Record delivery', deliveryText(d.transfer)),
    '</table>',
    assessmentPart(d.assessment),
    d.interventions
      ? interventionsPart(d.interventions, d.assessment.incident.status)
      : note('Interventions & triage not recorded.'),
    d.handover
      ? handoverPart(d.handover)
      : note('No handover was saved for this evacuation on this tablet.'),
    d.evacuation
      ? evacuationPart(d.evacuation)
      : note('Prepare Evacuation was not saved; the handover is not complete.'),
    '<footer>Contains personal medical information. Made from the records ',
    'saved on this tablet at the time shown above; later corrections are not ',
    'included.</footer></body></html>',
  ].join('');
}

/** Suggested file name: "JEEVAN-report-PAT-00042-20261214-1132". */
export function reportName(d: ReportData): string {
  const at = new Date(d.generatedAt);
  const two = (n: number) => String(n).padStart(2, '0');
  const stamp = `${at.getFullYear()}${two(at.getMonth() + 1)}${two(
    at.getDate(),
  )}-${two(at.getHours())}${two(at.getMinutes())}`;
  const id = d.patient.id.replace(/[^A-Za-z0-9-]+/g, '-');
  return `${APP_BRAND}-report-${id}-${stamp}`;
}
