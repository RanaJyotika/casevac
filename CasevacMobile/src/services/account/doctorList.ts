/**
 * Doctors a medic keeps in their own account on this tablet, offered in the
 * "Treating doctor" dropdown beside the medical officers downloaded from the
 * dashboard. Each signed-in user has their own list.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const STORAGE_KEY = 'casevac.accountDoctors.v1';
export const DOCTOR_NAME_MAX = 100;

export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

/** The doctor chosen for a casualty, stored on the record as a snapshot. */
export interface TreatingDoctor {
  /** With rank, as shown: "Maj Meera Iyer". */
  name: string;
  /** Personnel ID when picked from the dashboard's staff list. */
  displayId: string | null;
  /** ACCOUNT = typed into the medic's own list; DIRECTORY = staff list. */
  source: 'ACCOUNT' | 'DIRECTORY';
}

export function readTreatingDoctor(value: unknown): TreatingDoctor | null {
  const v = value as Partial<TreatingDoctor> | null | undefined;
  return v && typeof v.name === 'string' && v.name
    ? {
        name: v.name,
        displayId: typeof v.displayId === 'string' ? v.displayId : null,
        source: v.source === 'DIRECTORY' ? 'DIRECTORY' : 'ACCOUNT',
      }
    : null;
}

/** "Maj Meera Iyer (DOC-00001)" */
export const doctorLabel = (d: TreatingDoctor): string =>
  d.displayId ? `${d.name} (${d.displayId})` : d.name;

const clean = (name: string) => name.trim().replace(/\s+/g, ' ');
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export type DoctorNameCheck =
  | { ok: true; name: string }
  | { ok: false; error: string };

export function checkDoctorName(
  raw: string,
  existing: readonly string[],
): DoctorNameCheck {
  const name = clean(raw);
  if (!name) {
    return { ok: false, error: 'Enter the doctor’s name.' };
  }
  if (name.length > DOCTOR_NAME_MAX) {
    return {
      ok: false,
      error: `Name is too long (${DOCTOR_NAME_MAX} characters max).`,
    };
  }
  if (existing.some(e => same(e, name))) {
    return { ok: false, error: `${name} is already in your list.` };
  }
  return { ok: true, name };
}

export class DoctorListStore {
  constructor(private readonly storage: KeyValueStorage = AsyncStorage) {}

  private async all(): Promise<Record<string, string[]>> {
    try {
      const raw = await this.storage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  async list(userId: string): Promise<string[]> {
    return (await this.all())[userId.toUpperCase()] ?? [];
  }

  private async write(userId: string, names: string[]): Promise<string[]> {
    const sorted = [...names].sort((a, b) => a.localeCompare(b));
    await this.storage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        ...(await this.all()),
        [userId.toUpperCase()]: sorted,
      }),
    );
    return sorted;
  }

  /** Adds a checked name (see checkDoctorName) and returns the new list. */
  async add(userId: string, name: string): Promise<string[]> {
    return this.write(userId, [...(await this.list(userId)), clean(name)]);
  }

  /** Removes a name. Records that already name the doctor keep it. */
  async remove(userId: string, name: string): Promise<string[]> {
    return this.write(
      userId,
      (await this.list(userId)).filter(n => !same(n, name)),
    );
  }
}

let defaultStore: DoctorListStore | null = null;
export function getDoctorListStore(): DoctorListStore {
  defaultStore ??= new DoctorListStore();
  return defaultStore;
}
