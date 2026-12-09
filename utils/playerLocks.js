const { activeGambling, processingUsers } = require('./gamblingState');
function lockPlayers(ids) {
  const unique = [...new Set(ids)];
  if (unique.some(id => processingUsers.has(id) || activeGambling.has(id))) return null;
  const held = [];
  for (const id of unique) {
    const token = activeGambling.acquire(id);
    if (!token) { for (const [u,t] of held) activeGambling.release(u,t); return null; }
    held.push([id,token]);
  }
  return () => { for (const [u,t] of held) activeGambling.release(u,t); };
}
module.exports = { lockPlayers };
