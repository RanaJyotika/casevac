/**
 * PostgreSQL access for sync: devices and the append-only event log
 * (db/migrations/0002_sync_events.sql). Connects as the app role, which can
 * insert and read events but never change or delete them.
 */
import pg from "pg";
import { poolFor } from "../data/pg-pool";
import type { Facility, PulledEvent, SyncEvent } from "./protocol";

export interface DeviceRecord {
  deviceId: string;
  /** Raw 32-byte Ed25519 public key. */
  publicKey: Buffer;
  unit: string;
  label: string | null;
  registeredBy: string;
  registeredAt: string;
  lastSignedInBy: string | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
}

interface DeviceRow {
  device_id: string;
  public_key: Buffer;
  unit: string;
  label: string | null;
  registered_by: string;
  registered_at: Date;
  last_signed_in_by: string | null;
  last_seen_at: Date | null;
  revoked_at: Date | null;
}

const deviceFromRow = (r: DeviceRow): DeviceRecord => ({
  deviceId: r.device_id,
  publicKey: r.public_key,
  unit: r.unit,
  label: r.label,
  registeredBy: r.registered_by,
  registeredAt: r.registered_at.toISOString(),
  lastSignedInBy: r.last_signed_in_by,
  lastSeenAt: r.last_seen_at ? r.last_seen_at.toISOString() : null,
  revokedAt: r.revoked_at ? r.revoked_at.toISOString() : null,
});

/** An event with how it reached this server (for the Casualty Records pages). */
export interface StoredEvent extends Omit<PulledEvent, "signature"> {
  receivedAt: string;
  /** The tablet that sent it; another one than `deviceId` when it was relayed. */
  receivedVia: string;
}

/** A tablet and how much of what it wrote has arrived. */
export interface DeviceSyncStatus extends Omit<DeviceRecord, "publicKey"> {
  /** Events written by this tablet that are stored here. */
  received: number;
  /** Highest number this tablet gave an event; it numbers them 1, 2, 3 … */
  highestSeq: number;
  lastReceivedAt: string | null;
}

/** REGISTERED = new · UPDATED = known, same key · KEY_MISMATCH = ID or key already bound to something else. */
export type DeviceRegistration = "REGISTERED" | "UPDATED" | "KEY_MISMATCH" | "REVOKED";

export type AppendResult =
  | { eventId: string; status: "STORED" | "DUPLICATE"; serverSeq: number }
  | { eventId: string; status: "REJECTED"; error: "EVENT_ID_CONFLICT" | "DEVICE_SEQ_CONFLICT"; message: string };

interface EventRow {
  server_seq: string;
  event_id: string;
  casualty_id: string;
  episode_id: string | null;
  type: string;
  schema_v: number;
  payload: Record<string, unknown>;
  supersedes: string[];
  author_id: string;
  facility: Facility;
  device_id: string;
  device_seq: string;
  recorded_at: Date;
  signature: Buffer;
}

const EVENT_SELECT = `
  SELECT e.server_seq, e.event_id, e.casualty_id, e.episode_id, e.type, e.schema_v, e.payload,
         e.supersedes::text[] AS supersedes, e.author_id, e.facility, e.device_id, e.device_seq,
         e.recorded_at, e.signature
  FROM event e`;

const eventFromRow = (r: EventRow): PulledEvent => ({
  serverSeq: Number(r.server_seq),
  eventId: r.event_id,
  casualtyId: r.casualty_id,
  episodeId: r.episode_id,
  type: r.type,
  schemaV: r.schema_v,
  payload: r.payload,
  supersedes: r.supersedes,
  authorId: r.author_id,
  facility: r.facility,
  deviceId: r.device_id,
  deviceSeq: Number(r.device_seq),
  recordedAt: r.recorded_at.toISOString(),
  signature: r.signature.toString("base64url"),
});

export class SyncStore {
  constructor(private readonly pool: pg.Pool) {}

  static connect(connectionString: string): SyncStore {
    return new SyncStore(poolFor(connectionString));
  }

  /* ------------------------------ Devices ------------------------------ */

  async registerDevice(input: {
    deviceId: string;
    publicKey: Buffer;
    unit: string;
    label: string | null;
    userId: string;
  }): Promise<DeviceRegistration> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const { rows } = await this.pool.query<DeviceRow>(
        "SELECT * FROM device WHERE device_id = $1 OR public_key = $2",
        [input.deviceId, input.publicKey],
      );
      if (rows.length === 0) {
        const inserted = await this.pool.query(
          `INSERT INTO device (device_id, public_key, unit, label, registered_by, last_signed_in_by, last_seen_at)
           VALUES ($1, $2, $3, $4, $5, $5, now()) ON CONFLICT DO NOTHING`,
          [input.deviceId, input.publicKey, input.unit, input.label, input.userId],
        );
        if (inserted.rowCount === 1) return "REGISTERED";
        continue; // registered concurrently: look again
      }
      const known = rows[0];
      if (rows.length > 1 || known.device_id !== input.deviceId || !known.public_key.equals(input.publicKey)) {
        return "KEY_MISMATCH";
      }
      if (known.revoked_at) return "REVOKED";
      // The tablet follows the medic who signs in on it.
      await this.pool.query(
        `UPDATE device SET unit = $2, label = COALESCE($3, label), last_signed_in_by = $4, last_seen_at = now()
         WHERE device_id = $1`,
        [input.deviceId, input.unit, input.label, input.userId],
      );
      return "UPDATED";
    }
    return "KEY_MISMATCH";
  }

  async getDevice(deviceId: string): Promise<DeviceRecord | null> {
    const { rows } = await this.pool.query<DeviceRow>("SELECT * FROM device WHERE device_id = $1", [deviceId]);
    return rows[0] ? deviceFromRow(rows[0]) : null;
  }

  async getDevices(deviceIds: string[]): Promise<Map<string, DeviceRecord>> {
    if (deviceIds.length === 0) return new Map();
    const { rows } = await this.pool.query<DeviceRow>("SELECT * FROM device WHERE device_id = ANY($1::uuid[])", [
      deviceIds,
    ]);
    return new Map(rows.map(r => [r.device_id, deviceFromRow(r)]));
  }

  async touchDevice(deviceId: string): Promise<void> {
    await this.pool.query("UPDATE device SET last_seen_at = now() WHERE device_id = $1", [deviceId]);
  }

  /* ------------------------------- Events ------------------------------- */

  /**
   * Stores already-verified events pushed by `viaDeviceId`, in one
   * transaction. Appends are serialised by an advisory lock, so server_seq
   * values become visible in order and a pull never skips one.
   */
  async appendEvents(events: SyncEvent[], viaDeviceId: string): Promise<AppendResult[]> {
    const results: AppendResult[] = [];
    if (events.length === 0) return results;
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('casevac.event.append'))");
      for (const e of events) {
        const signature = Buffer.from(e.signature, "base64url");
        await client.query("SAVEPOINT one_event");
        try {
          const inserted = await client.query<{ server_seq: string }>(
            `INSERT INTO event (event_id, casualty_id, episode_id, type, schema_v, payload, supersedes, author_id,
                                facility, device_id, device_seq, recorded_at, signature, received_via)
             VALUES ($1, $2, $3, $4, $5, $6, $7::uuid[], $8, $9, $10, $11, $12, $13, $14)
             ON CONFLICT (event_id) DO NOTHING
             RETURNING server_seq`,
            [
              e.eventId, e.casualtyId, e.episodeId, e.type, e.schemaV, JSON.stringify(e.payload), e.supersedes,
              e.authorId, e.facility, e.deviceId, e.deviceSeq, e.recordedAt, signature, viaDeviceId,
            ],
          );
          if (inserted.rows[0]) {
            results.push({ eventId: e.eventId, status: "STORED", serverSeq: Number(inserted.rows[0].server_seq) });
          } else {
            const existing = await client.query<{ server_seq: string; device_id: string; device_seq: string; signature: Buffer }>(
              "SELECT server_seq, device_id, device_seq, signature FROM event WHERE event_id = $1",
              [e.eventId],
            );
            const r = existing.rows[0];
            if (r.device_id === e.deviceId && Number(r.device_seq) === e.deviceSeq && r.signature.equals(signature)) {
              results.push({ eventId: e.eventId, status: "DUPLICATE", serverSeq: Number(r.server_seq) });
            } else {
              results.push({
                eventId: e.eventId,
                status: "REJECTED",
                error: "EVENT_ID_CONFLICT",
                message: "A different event with this eventId is already stored.",
              });
            }
          }
          await client.query("RELEASE SAVEPOINT one_event");
        } catch (error) {
          await client.query("ROLLBACK TO SAVEPOINT one_event");
          const pgError = error as { code?: string; constraint?: string };
          if (pgError.code === "23505" && pgError.constraint === "event_device_id_device_seq_key") {
            results.push({
              eventId: e.eventId,
              status: "REJECTED",
              error: "DEVICE_SEQ_CONFLICT",
              message: "This tablet already stored a different event under the same deviceSeq.",
            });
          } else {
            throw error;
          }
        }
      }
      await client.query("COMMIT");
      return results;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Events after `after` for every casualty that a device of `unit` wrote or
   * relayed an event for. (A custody-based rule replaces this once
   * projections exist.)
   */
  async pullEvents(unit: string, after: number, limit: number): Promise<PulledEvent[]> {
    const { rows } = await this.pool.query<EventRow>(
      `${EVENT_SELECT}
       WHERE e.server_seq > $2
         AND e.casualty_id IN (
           SELECT x.casualty_id FROM event x
           JOIN device d ON d.device_id = x.device_id OR d.device_id = x.received_via
           WHERE d.unit = $1)
       ORDER BY e.server_seq
       LIMIT $3`,
      [unit, after, limit],
    );
    return rows.map(eventFromRow);
  }

  /* ---------------------------- Dashboard views ---------------------------- */

  /** Every stored event, or those of one casualty, in the order received. */
  async listEvents(casualtyId: string | null = null): Promise<StoredEvent[]> {
    const { rows } = await this.pool.query<Omit<EventRow, "signature"> & { received_at: Date; received_via: string }>(
      `SELECT e.server_seq, e.event_id, e.casualty_id, e.episode_id, e.type, e.schema_v, e.payload,
              e.supersedes::text[] AS supersedes, e.author_id, e.facility, e.device_id, e.device_seq,
              e.recorded_at, e.received_at, e.received_via
       FROM event e
       WHERE $1::uuid IS NULL OR e.casualty_id = $1
       ORDER BY e.server_seq`,
      [casualtyId],
    );
    return rows.map(r => ({
      serverSeq: Number(r.server_seq),
      eventId: r.event_id,
      casualtyId: r.casualty_id,
      episodeId: r.episode_id,
      type: r.type,
      schemaV: r.schema_v,
      payload: r.payload,
      supersedes: r.supersedes,
      authorId: r.author_id,
      facility: r.facility,
      deviceId: r.device_id,
      deviceSeq: Number(r.device_seq),
      recordedAt: r.recorded_at.toISOString(),
      receivedAt: r.received_at.toISOString(),
      receivedVia: r.received_via,
    }));
  }

  /** The casualty an evacuation (episode) or casualty ID belongs to. */
  async findCasualtyId(id: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ casualty_id: string }>(
      "SELECT casualty_id FROM event WHERE casualty_id = $1 OR episode_id = $1 LIMIT 1",
      [id],
    );
    return rows[0]?.casualty_id ?? null;
  }

  async listDeviceSync(): Promise<DeviceSyncStatus[]> {
    const { rows } = await this.pool.query<
      DeviceRow & { received: string; highest_seq: string; last_received_at: Date | null }
    >(
      `SELECT d.*, count(e.event_id) AS received, COALESCE(max(e.device_seq), 0) AS highest_seq,
              max(e.received_at) AS last_received_at
       FROM device d LEFT JOIN event e ON e.device_id = d.device_id
       GROUP BY d.device_id
       ORDER BY d.last_seen_at DESC NULLS LAST, d.registered_at`,
    );
    return rows.map(r => {
      const { publicKey: _publicKey, ...device } = deviceFromRow(r);
      return {
        ...device,
        received: Number(r.received),
        highestSeq: Number(r.highest_seq),
        lastReceivedAt: r.last_received_at ? r.last_received_at.toISOString() : null,
      };
    });
  }
}
