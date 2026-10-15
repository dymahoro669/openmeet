const asar = require('@electron/asar');
const p = process.argv[2] || 'D:/AiProject/REA/rebuild/dist-package-new/win-unpacked/resources/app.asar';
const list = asar.listPackage(p);
const has = (name) => list.filter((x) => x.split(/[\\/]/).includes(name)).length;
for (const name of ['werift', 'ws', 'mediabunny', 'tweetnacl', 'buffer', 'multicast-dns', 'zod', 'sql.js', '@openmeet', '@fidm', 'debug']) {
  const n = has(name);
  console.log(`${n ? 'OK ' : 'MISSING'} ${name} (${n} entries)`);
}
const mods = list.filter((x) => x.includes('app\\dist') && x.endsWith('manifest.json'));
console.log('\nmodules:', mods.map((m) => m.replace(/^.*app[\\/]dist[\\/]/, '').replace(/[\\/]manifest\.json$/, '')).join(', '));
