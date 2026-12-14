/**
 * A medic's own changes to their name and phone, kept on this tablet.
 *
 * Accounts belong to the admin dashboard, so a change made here is laid over
 * the profile at sign-in until the dashboard itself has a new name for the
 * person — from then on the dashboard's wins. Role, unit and user ID can only
 * be changed by the admin.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Clinician } from '../../types';
import type { KeyValueStorage } from './doctorList';

const STORAGE_KEY = 'casevac.profileEdits.v1';
export const PERSON_NAME_MAX = 100;

interface ProfileEdit {
  /** The dashboard's name when the edit was made. */
  baseName: string;
  /** null = not changed. */
  name: string | null;
  phone: string | null;
  savedAt: string;
}

/** An error message, or null when the name can be used. */
export function checkPersonName(name: string): string | null {
  const n = name.trim();
  if (!n) {
    return 'Enter the full name.';
  }
  return n.length > PERSON_NAME_MAX
    ? `Name is too long (${PERSON_NAME_MAX} characters max).`
    : null;
}

/** An error message, or null when the phone number can be used. */
export function checkPhone(phone: string): string | null {
  const digits = phone.replace(/\D/g, '');
  return /^\+?[\d ()-]+$/.test(phone.trim()) &&
    digits.length >= 7 &&
    digits.length <= 15
    ? null
    : 'Enter a valid phone number (7 to 15 digits).';
}

export class ProfileEditStore {
  constructor(private readonly storage: KeyValueStorage = AsyncStorage) {}

  private async all(): Promise<Record<string, ProfileEdit>> {
    try {
      const raw = await this.storage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  /** The signed-in profile with this medic's own changes laid over it. */
  async apply(clinician: Clinician): Promise<Clinician> {
    const edit = (await this.all())[clinician.id.toUpperCase()];
    if (!edit) {
      return clinician;
    }
    return {
      ...clinician,
      ...(edit.name && edit.baseName === clinician.displayName
        ? { displayName: edit.name }
        : {}),
      ...(edit.phone ? { phone: edit.phone } : {}),
    };
  }

  /** Saves the change and returns the profile as it now is. */
  async save(
    clinician: Clinician,
    change: { name: string; phone: string },
  ): Promise<Clinician> {
    const all = await this.all();
    const key = clinician.id.toUpperCase();
    const old = all[key];
    const name = change.name.trim().replace(/\s+/g, ' ');
    const phone = change.phone.trim();
    // Renamed before: the dashboard's name is the one kept with that edit.
    const baseName =
      old?.name && old.name === clinician.displayName
        ? old.baseName
        : clinician.displayName;
    all[key] = {
      baseName,
      name: name === baseName ? null : name,
      phone: phone || null,
      savedAt: new Date().toISOString(),
    };
    await this.storage.setItem(STORAGE_KEY, JSON.stringify(all));
    return { ...clinician, displayName: name, phone: phone || undefined };
  }
}

let defaultStore: ProfileEditStore | null = null;
export function getProfileEditStore(): ProfileEditStore {
  defaultStore ??= new ProfileEditStore();
  return defaultStore;
}
