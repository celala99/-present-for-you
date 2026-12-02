import {readFile, readdir, appendFile} from 'node:fs/promises';
const assets = {};
for (const file of await readdir('web')) assets['/' + file] = await readFile('web/' + file,'utf8');
await appendFile('dist/server/index.js', '\nconst assets = '+JSON.stringify(assets)+';\n');
