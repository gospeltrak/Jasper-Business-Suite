import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  OfflineLedgerConflict, acceptNativeOfflineCommand, withOfflineLedgerTransaction,
  type OfflineCommand, type OfflineServerCallbacks, type OfflineSqlClient,
  type OfflineSqlPool, type VerifiedOfflineCaller,
} from './nativeOfflineLedger.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const digest = (token: string) => createHash('sha256').update(token, 'ascii').digest();
const denied = () => new OfflineLedgerConflict('This Android device is not authorized for this branch.');

export interface AndroidEnrollment {
  deviceId: string;
  // Internal helper compatibility only. The HTTP route never echoes proof;
  // Android supplies a secret already saved in its encrypted local vault.
  deviceSecret: string;
}

export interface NativeDeviceAuthorization {
  // Resolve the authenticated actor and scope in the route before calling this
  // service. These checks must re-read current membership, role and branch
  // access using this transaction. A request's actor and role are not proof.
  requireBranchOwner(tx: OfflineSqlClient, caller: VerifiedOfflineCaller): Promise<void>;
  requireOperationAccess: OfflineServerCallbacks['verifyFreshPermissions'];
}

async function requireLiveScope(tx: OfflineSqlClient, caller: VerifiedOfflineCaller) {
  const scope = await tx.query(
    `SELECT b.id FROM public.branches b
      WHERE b.tenant_id=$1::uuid AND b.id=$2::uuid AND b.status='active'
        AND NOT b.is_locked AND b.archived_at IS NULL
        AND EXISTS (SELECT 1 FROM public.users u WHERE u.id=$3::uuid
             AND u.is_active AND NOT coalesce(u.is_duress,false))
     FOR SHARE OF b`,
    [caller.tenantId, caller.branchId, caller.actorId],
  );
  if (scope.rows.length !== 1) throw denied();
}

export async function enrollOfflineAndroid(
  pool: OfflineSqlPool,
  caller: VerifiedOfflineCaller,
  deviceId: string,
  authorize: Pick<NativeDeviceAuthorization, 'requireBranchOwner'>,
  durableProof?: string,
): Promise<AndroidEnrollment> {
  if (![caller.tenantId, caller.branchId, caller.actorId, deviceId].every(x => UUID.test(x)) ||
      (durableProof!==undefined && !TOKEN.test(durableProof))) throw denied();
  return withOfflineLedgerTransaction(pool, async tx => {
    const workspace = await tx.query(
      'SELECT tenant_id FROM public.tenant_workspaces WHERE tenant_id=$1::uuid FOR UPDATE',
      [caller.tenantId],
    );
    if (workspace.rows.length !== 1) throw denied();
    await requireLiveScope(tx, caller);
    await authorize.requireBranchOwner(tx, caller);
    const deviceSecret = durableProof ?? randomBytes(32).toString('base64url');
    const enrolled = await tx.query(
      `INSERT INTO private.native_offline_android_devices
           (tenant_id, branch_id, device_id, enrolled_by, secret_digest)
         VALUES ($1::uuid,$2::uuid,$3::text,$4::uuid,$5::text)
         ON CONFLICT DO NOTHING RETURNING device_id`,
      [caller.tenantId, caller.branchId, deviceId, caller.actorId, digest(deviceSecret).toString('hex')],
    );
    // No implicit replacement or secret rotation: the old device could hold
    // unsynced sales. Transfers need a separate reconciliation workflow.
    if (enrolled.rows.length !== 1) {
      if (durableProof!==undefined) {
        const prior=await tx.query(
          `SELECT d.secret_digest FROM private.native_offline_android_devices d
            WHERE d.tenant_id=$1::uuid AND d.branch_id=$2::uuid AND d.device_id=$3::text
              AND d.enrolled_by=$4::uuid AND d.retired_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM private.native_offline_operation_ledger l
                WHERE l.tenant_id=d.tenant_id AND l.branch_id=d.branch_id AND l.device_id=d.device_id)
            FOR SHARE OF d`,
          [caller.tenantId,caller.branchId,deviceId,caller.actorId],
        );
        const saved=prior.rows[0]?.secret_digest;
        if(typeof saved==='string'&&/^[a-f0-9]{64}$/.test(saved) &&
            timingSafeEqual(Buffer.from(saved,'hex'),digest(durableProof))) return {deviceId,deviceSecret};
      }
      throw new OfflineLedgerConflict('This branch already has an offline Android device.');
    }
    return { deviceId, deviceSecret };
  });
}

export async function verifyAndroidDevice(
  tx: OfflineSqlClient, caller: VerifiedOfflineCaller, command: Pick<OfflineCommand,"deviceId">, secret: string,
) {
  if (!TOKEN.test(secret) || !UUID.test(command.deviceId)) throw denied();
  await requireLiveScope(tx, caller);
  const result = await tx.query(
    `SELECT secret_digest FROM private.native_offline_android_devices
       WHERE tenant_id=$1::uuid AND branch_id=$2::uuid AND device_id=$3::text
         AND retired_at IS NULL FOR SHARE`,
    [caller.tenantId, caller.branchId, command.deviceId],
  );
  const hash = result.rows[0]?.secret_digest;
  if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash) ||
      !timingSafeEqual(Buffer.from(hash, 'hex'), digest(secret))) throw denied();
}

/**
 * Authenticated integration entry, not an enabled HTTP route. The route may
 * acknowledge success only after the real business writer and ledger commit
 * together. Do not pass a callback that writes through a separate RPC or that
 * returns true without updating normalized business, stock, and money records.
 */
export function syncEnrolledAndroid(
  pool: OfflineSqlPool, caller: VerifiedOfflineCaller, command: OfflineCommand,
  deviceSecret: string, authorize: Pick<NativeDeviceAuthorization, 'requireOperationAccess'>,
  applyEffects: OfflineServerCallbacks['applyAtomicEffects'],
) {
  if (!TOKEN.test(deviceSecret)) return Promise.reject(denied());
  return acceptNativeOfflineCommand(pool, caller, command, {
    async verifyFreshPermissions(tx, verified, op) {
      await verifyAndroidDevice(tx, verified, op, deviceSecret);
      await authorize.requireOperationAccess(tx, verified, op);
    },
    applyAtomicEffects: applyEffects,
  });
}
