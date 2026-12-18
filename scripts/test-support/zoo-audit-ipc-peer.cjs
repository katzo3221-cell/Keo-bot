// Synthetic transport peer; no database or Discord connection.
'use strict';
const { once } = require('node:events');
const { writeFile } = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { deliverAudit, send } = require('./zoo-audit-ipc.cjs');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function run() {
  const [[packet]] = await Promise.all([once(process, 'message'), send({ ready: true })]);
  const { mode, schedule, proofOperationIds, evidencePath } = packet;
  const ids = schedule.map(row => [row.id, row.actor, row.kind]);
  const input = [0, 12, [[], []]];
  const proofs = proofOperationIds.map(id => {
    const row = schedule.find(request => request.id === id);
    return { id, actor: row.actor, kind: row.kind, resultDigest: digest(row),
      ...(row.kind === 'battle-pve' && { input, inputDigest: digest(input), outcomeDigest: digest(input) }) };
  });
  const result = { receipts: ids.length, matchedReceipts: ids.length, expectedReceipts: ids.length,
    missingExpectedReceipts: 0, scheduledOperations: ids.length, checkedPlayers: 192, fences: 32,
    normalReceipts: ids.length - 2, battles: ids.filter(r => r[2] === 'battle-pve').length,
    ledgerDigest: digest(ids), normalLedgerDigest: digest(ids.slice(0, -2)),
    violations: {}, proofReceipts: proofs, receiptIdentities: ids };
  if (mode === 'legacy') { process.send({ result }); return; }
  if (mode === 'exit') return;
  if (mode === 'truncated') {
    require('node:fs').writeSync(Number(process.channel.fd), '{"result":{}');
    return;
  }
  if (mode === 'incomplete') result.receiptIdentities.pop();
  await deliverAudit(result, evidencePath, () => writeFile(evidencePath + '.cleaned', 'acknowledged'));
}
run().catch(() => { process.exitCode = 2; }).finally(() => { if (process.connected) process.disconnect(); });
