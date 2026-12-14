/**
 * Requests for a new account, made on the login screen.
 *
 * There is no self sign-up: the admin decides who gets an account, and issues
 * the user ID and password. A request gives no access and holds no password.
 * It waits on this tablet; sending it to the dashboard is not built yet, so
 * the screen says so and nothing here claims it was sent.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { LoginStation } from '../auth/station';
import type { KeyValueStorage } from './doctorList';
import { checkPersonName, checkPhone } from './profile';

const STORAGE_KEY = 'casevac.accountRequests.v1';

export type RequestedRole = 'MEDIC' | 'DOCTOR';
export const ROLE_LABEL: Record<RequestedRole, string> = {
  MEDIC: 'Medic',
  DOCTOR: 'Doctor',
};

export interface AccountRequestInput {
  fullName: string;
  rank: string;
  phone: string;
  unit: string;
  /** null until picked — never pre-selected. */
  role: RequestedRole | null;
  station: LoginStation | null;
}

export interface AccountRequest extends AccountRequestInput {
  id: string;
  role: RequestedRole;
  station: LoginStation;
  requestedAt: string;
}

type CheckedRequest = Omit<AccountRequest, 'id' | 'requestedAt'>;

export const EMPTY_REQUEST: AccountRequestInput = {
  fullName: '',
  rank: '',
  phone: '',
  unit: '',
  role: null,
  station: null,
};

export type RequestErrors = Partial<Record<keyof AccountRequestInput, string>>;

export function validateAccountRequest(
  input: AccountRequestInput,
): { ok: true; value: CheckedRequest } | { ok: false; errors: RequestErrors } {
  const errors: RequestErrors = {};
  const name = checkPersonName(input.fullName);
  if (name) {
    errors.fullName = name;
  }
  const phone = checkPhone(input.phone);
  if (phone) {
    errors.phone = phone;
  }
  if (!input.rank.trim()) {
    errors.rank = 'Enter the rank.';
  }
  if (!input.unit.trim()) {
    errors.unit = 'Enter the unit.';
  }
  if (!input.role) {
    errors.role = 'Choose Medic or Doctor.';
  }
  if (!input.station) {
    errors.station = 'Choose the station.';
  }
  if (Object.keys(errors).length || !input.role || !input.station) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    value: {
      fullName: input.fullName.trim(),
      rank: input.rank.trim(),
      phone: input.phone.trim(),
      unit: input.unit.trim(),
      role: input.role,
      station: input.station,
    },
  };
}

function newRequestId(): string {
  const random = Math.floor(Math.random() * 1e6).toString(36);
  return `REQ-${Date.now().toString(36)}-${random}`.toUpperCase();
}

export class AccountRequestStore {
  constructor(private readonly storage: KeyValueStorage = AsyncStorage) {}

  async list(): Promise<AccountRequest[]> {
    try {
      const raw = await this.storage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async add(value: CheckedRequest): Promise<AccountRequest[]> {
    const next = [
      { ...value, id: newRequestId(), requestedAt: new Date().toISOString() },
      ...(await this.list()),
    ];
    await this.storage.setItem(STORAGE_KEY, JSON.stringify(next));
    return next;
  }

  async remove(id: string): Promise<AccountRequest[]> {
    const next = (await this.list()).filter(r => r.id !== id);
    await this.storage.setItem(STORAGE_KEY, JSON.stringify(next));
    return next;
  }
}

let defaultStore: AccountRequestStore | null = null;
export function getAccountRequestStore(): AccountRequestStore {
  defaultStore ??= new AccountRequestStore();
  return defaultStore;
}
