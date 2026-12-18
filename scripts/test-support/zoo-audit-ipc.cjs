'use strict';

const { once } = require('node:events');
const fs = require('node:fs/promises');
const { dirname } = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

function send(packet) {
  return new Promise((resolve, reject) => process.send(packet, error => error ? reject(error) : resolve()));
}

async function deliverAudit(result, path, cleanup) {
  const bytes = Buffer.from(JSON.stringify(result));
  const digest = createHash('sha256').update(bytes).digest('hex');
  const directory = dirname(path);
  await fs.mkdir(directory, { recursive: true });
  const temp = path + '.' + randomUUID();
  const file = await fs.open(temp, 'wx', 0o600);
  try {
    await file.writeFile(bytes);
    await file.sync();
  } finally { await file.close(); }
  await fs.rename(temp, path);
  const dir = await fs.open(directory, 'r');
  try { await dir.sync(); } finally { await dir.close(); }

  const controller = new AbortController();
  const disconnected = () => controller.abort();
  process.once('disconnect', disconnected);
  const timer = setTimeout(disconnected, 30000);
  try {
    const [[ack]] = await Promise.all([
      once(process, 'message', { signal: controller.signal }),
      send({ result, digest }),
    ]);
    if (ack?.auditStored !== digest) throw Error('audit-ack-invalid');
    if (cleanup && Object.keys(result.violations).length === 0) await cleanup();
  } finally {
    clearTimeout(timer);
    controller.abort();
    process.off('disconnect', disconnected);
  }
}

module.exports = { send, deliverAudit };
