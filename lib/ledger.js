import { transaction, get, run } from '../db-helpers.js';

function assertInt(value, name) {
  if (!Number.isInteger(value)) {
    throw new Error(`${name} skal være et heltal`);
  }
}

export async function postLedgerEntry({
  clubId,
  txType,
  amount,
  description,
  idempotencyKey,
  relatedType = null,
  relatedId = null,
  allowNegative = false,
}) {
  assertInt(clubId, 'clubId');
  assertInt(amount, 'amount');
  if (!txType || !description || !idempotencyKey) {
    throw new Error('txType, description og idempotencyKey er påkrævet');
  }

  return transaction(async () => {
    const existing = await get(
      'SELECT id, club_id, amount, created_at FROM financial_transactions WHERE idempotency_key = ?',
      [idempotencyKey]
    );
    if (existing) {
      const club = await get('SELECT credits FROM clubs WHERE id = ?', [clubId]);
      return {
        applied: false,
        duplicate: true,
        entryId: existing.id,
        credits: club ? Number(club.credits) : null,
      };
    }

    const club = await get('SELECT id, credits FROM clubs WHERE id = ?', [clubId]);
    if (!club) {
      throw new Error(`Klub ${clubId} findes ikke`);
    }

    const currentCredits = Number(club.credits);
    const nextCredits = currentCredits + amount;
    if (!allowNegative && nextCredits < 0) {
      throw new Error('Utilstrækkelig saldo til postering');
    }

    const ins = await run(
      `INSERT INTO financial_transactions
        (club_id, tx_type, amount, balance_after, related_type, related_id, description, idempotency_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [clubId, txType, amount, nextCredits, relatedType, relatedId ? String(relatedId) : null, description, idempotencyKey]
    );

    await run('UPDATE clubs SET credits = ? WHERE id = ?', [nextCredits, clubId]);

    return {
      applied: true,
      duplicate: false,
      entryId: Number(ins.lastInsertRowid),
      balanceAfter: nextCredits,

      credits: nextCredits,
    };
  });
}

export async function enqueueJob({ jobType, entityId, scheduledFor, idempotencyKey }) {
  if (!jobType || !entityId || !scheduledFor || !idempotencyKey) {
    throw new Error('jobType, entityId, scheduledFor og idempotencyKey er påkrævet');
  }
  return transaction(async () => {
    const existing = await get('SELECT id, status FROM jobs WHERE idempotency_key = ?', [idempotencyKey]);
    if (existing) return { created: false, jobId: existing.id, status: existing.status };

    const ins = await run(
      `INSERT INTO jobs (job_type, entity_id, scheduled_for, status, idempotency_key)
       VALUES (?, ?, ?, 'pending', ?)`,
      [jobType, String(entityId), scheduledFor, idempotencyKey]
    );
    const jobId = Number(ins.lastInsertRowid);
    await run(
      'INSERT INTO job_logs (job_id, status, message) VALUES (?, ?, ?)',
      [jobId, 'pending', 'Job oprettet']
    );
    return { created: true, jobId, status: 'pending' };
  });
}

export async function claimJob(jobId, workerId = 'worker-1') {
  assertInt(jobId, 'jobId');
  return transaction(async () => {
    const res = await run(
      `UPDATE jobs
       SET status = 'claimed', attempts = attempts + 1, locked_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status IN ('pending', 'retryable')`,
      [jobId]
    );
    if (res.changes === 0) return { claimed: false };
    await run(
      'INSERT INTO job_logs (job_id, status, message) VALUES (?, ?, ?)',
      [jobId, 'claimed', `Claimed af ${workerId}`]
    );
    return { claimed: true };
  });
}

export async function completeJob(jobId, message = 'OK') {
  assertInt(jobId, 'jobId');
  return transaction(async () => {
    await run(
      `UPDATE jobs SET status = 'completed', completed_at = CURRENT_TIMESTAMP, last_error = NULL WHERE id = ?`,
      [jobId]
    );
    await run(
      'INSERT INTO job_logs (job_id, status, message) VALUES (?, ?, ?)',
      [jobId, 'completed', message]
    );
  });
}

export async function failJob(jobId, errorMessage, retryable = true) {
  assertInt(jobId, 'jobId');
  const nextStatus = retryable ? 'retryable' : 'failed';
  return transaction(async () => {
    await run(
      `UPDATE jobs SET status = ?, last_error = ? WHERE id = ?`,
      [nextStatus, String(errorMessage), jobId]
    );
    await run(
      'INSERT INTO job_logs (job_id, status, message) VALUES (?, ?, ?)',
      [jobId, nextStatus, String(errorMessage)]
    );
  });
}
