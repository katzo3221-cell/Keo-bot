'use strict';

const { readFileSync } = require('node:fs');
const { basename } = require('node:path');
const { getHeapStatistics, getHeapSpaceStatistics } = require('node:v8');

const fields = ['Rss','Pss','Anonymous','Private_Clean','Private_Dirty','Shared_Clean','Shared_Dirty','Swap'];
function parseMappings(input) {
  const groups = new Map();
  let row;
  for (const line of input.split('\n')) {
    const header = /^[0-9a-f]+-[0-9a-f]+\s+([rwxps-]{4})\s+[0-9a-f]+\s+[0-9a-f]+:[0-9a-f]+\s+\d+\s*(.*)$/.exec(line);
    if (header) {
      const [, perms, raw] = header;
      const name = raw.trim();
      // Never emit full paths, addresses, command lines or environment variables.
      const category = !name ? 'anonymous' : name.startsWith('[') ? name : 'file';
      const label = category === 'file' ? basename(name.replace(/ \(deleted\)$/, '')) : category;
      const key = category + ':' + label + ':' + perms;
      if (!groups.has(key)) groups.set(key, { category, label, perms, regions: 0, ...Object.fromEntries(fields.map(k => [k,0])) });
      row = groups.get(key);
      row.regions++;
      continue;
    }
    const value = /^(Rss|Pss|Anonymous|Private_Clean|Private_Dirty|Shared_Clean|Shared_Dirty|Swap):\s+(\d+) kB$/.exec(line);
    if (row && value) row[value[1]] += Number(value[2]) * 1024;
  }
  return [...groups.values()].sort((a,b) => b.Rss-a.Rss || a.label.localeCompare(b.label));
}
function mappings(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('Invalid profiling pid');
  return parseMappings(readFileSync('/proc/' + pid + '/smaps','utf8'));
}
function heapSnapshot() {
  return { heap: process.memoryUsage(), physical: getHeapStatistics().total_physical_size,
    spaces: getHeapSpaceStatistics().map(({space_name,space_size,space_used_size,physical_space_size}) =>
      ({space_name,space_size,space_used_size,physical_space_size})) };
}
module.exports = { parseMappings, mappings, heapSnapshot };
