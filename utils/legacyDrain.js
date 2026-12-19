'use strict';
// Bridge candidate only. Explicit async leases; no global monkey patches.
// Driver monitoring is a supplemental conservative witness, not proof that
// every possible future callback is registered.
const { AsyncLocalStorage } = require('node:async_hooks');
const { setTimeout: delay } = require('node:timers/promises');
const { createDrainController } = require('../qa/legacy-drain/controller.cjs');

function createLegacyDrain({ controller = createDrainController(), report = () => {} } = {}) {
  const context = new AsyncLocalStorage(), collectors = new WeakMap();
  const driverPending = new Set(), attached = new WeakSet();
  const writeNames = new Set(['insert','update','delete','findandmodify','bulkwrite','committransaction','aborttransaction','create','createindexes','drop','dropdatabase','dropindexes','collmod','renamecollection','mapreduce']);
  let armed = false, monitoring = false, driverGeneration = 0;
  function uncertain() { if (armed) controller.recordUncertainty(); }
  function execute(lease, fn) {
    return context.run(lease, async () => {
      try { return await fn(); }
      catch (err) { lease.finish({ uncertain: true }); throw err; }
      finally { lease.finish(); }
    });
  }
  function run(kind, fn, onBlocked = () => undefined) {
    if (!armed) return fn();
    const lease = controller.admit(kind);
    return lease ? execute(lease, fn) : onBlocked();
  }
  function child(kind, fn) {
    if (!armed) return fn();
    const lease = context.getStore()?.child(kind);
    if (!lease) { uncertain(); throw Error('legacy-drain-untracked-continuation'); }
    return execute(lease, fn);
  }
  function createCollector(message, options, { newWork = false } = {}) {
    if (!armed) return message.createMessageComponentCollector(options);
    const life = context.getStore()?.child('game');
    if (!life) { uncertain(); throw Error('legacy-drain-untracked-collector'); }
    let collector;
    try { collector = message.createMessageComponentCollector(options); }
    catch(err) { life.finish({ uncertain:true }); throw err; }
    const info = { life, newWork, ended:false, endHandlers:0 };
    collectors.set(collector, info);
    collector.once('end', () => {
      info.ended = true;
      if (!info.endHandlers) life.finish();
    });
    return collector;
  }
  function register(collector, event, handler, once = false) {
    if (!armed) return collector[once?'once':'on'](event,handler);
    const info = collectors.get(collector);
    if (!info || !['collect','end'].includes(event) || info.ended) {
      uncertain(); throw Error('legacy-drain-untracked-listener');
    }
    if (event === 'end') info.endHandlers++;
    return collector[once?'once':'on'](event, (...args) => {
      if (event === 'collect' && (info.ended || (info.newWork && controller.snapshot().phase !== 'open'))) {
        if (info.newWork && !info.ended) {
          // This collector starts independent new bets, not continuation.
          // Do not admit another replay when the owner closes admission.
          const i=args[0];
          if (i?.reply) Promise.resolve(i.reply({content:'Maintenance: new rounds are closed.',flags:64})).catch(()=>{});
        }
        return;
      }
      const lease = info.life.child(event === 'end' ? 'settlement' : 'interaction');
      if (!lease) { uncertain(); return; }
      if (event === 'end' && --info.endHandlers === 0 && info.ended) info.life.finish();
      return execute(lease, () => handler(...args)).catch(() => {
        // Original collector callbacks can be detached by the emitter.
        // A failed callback is a conservative blocker, never a success.
        report('legacy-drain-callback-error');
      });
    });
  }
  function monitor(client) {
    if (!armed || attached.has(client)) return;
    attached.add(client);
    const key = e => String(e.address)+'/'+String(e.connectionId)+'/'+e.requestId;
    const isWrite = e => writeNames.has(String(e.commandName).toLowerCase());
    client.on('commandStarted', e => {
      const aggregateWrite = String(e.commandName).toLowerCase()==='aggregate' && e.command?.pipeline?.some(s=>s.$out || s.$merge);
      if (!isWrite(e) && !aggregateWrite) return;
      driverGeneration++;
      const k=key(e);
      if (driverPending.has(k) || controller.snapshot().phase==='drained') uncertain();
      driverPending.add(k);
    });
    function done(e, failed) {
      const k=key(e);
      if (!isWrite(e) && !driverPending.has(k)) return;
      if (!driverPending.delete(k)) uncertain();
      if (failed || e.reply?.writeConcernError || e.reply?.writeErrors?.length) uncertain();
      driverGeneration++;
    }
    client.on('commandSucceeded', e => done(e,false));
    client.on('commandFailed', e => done(e,true));
    monitoring=true;
  }
  function status() {
    const s=controller.snapshot();
    return {...s, monitoring, driverPending:driverPending.size,
      safe: monitoring && s.phase==='drained' && !s.pending && !s.failures && !driverPending.size};
  }
  async function drain({timeoutMs=30000,pollMs=20}={}) {
    controller.closeAdmission();
    const deadline=performance.now()+timeoutMs;
    const result=await controller.waitForDrain({timeoutMs,pollMs});
    if (!result.ok) return {...status(),reason:result.reason};
    // The controller was empty, but a driver command can still be active.
    // Never certify a late write or a failed driver outcome as safe.
    while(driverPending.size&&performance.now()<deadline) await delay(pollMs);
    const generation=driverGeneration;
    await delay(pollMs);
    if (generation!==driverGeneration) uncertain();
    return {...status(),reason:status().safe?null:'driver-or-coverage-not-proven'};
  }
  return {arm(){armed=true;},run,child,createCollector,
    on:(c,e,f)=>register(c,e,f),once:(c,e,f)=>register(c,e,f,true),
    uncertain,monitor,status,close:()=>controller.closeAdmission(),drain};
}
const bridge=createLegacyDrain({report:code=>console.error('[LegacyDrain]',code)});
module.exports={createLegacyDrain,bridge};
