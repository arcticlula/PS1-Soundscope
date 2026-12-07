// Puts the whole page in one file that works without a web server.
// Usage: node build.mjs [<out.html>]              with the BIOS's three number tables (from ../tables.json),
//                                                 into soundscope.html unless a file is given. The copy on lulalab.pt is made this way.
//        node build.mjs --shareable <out.html>    without them, so the page uses my own weights
//
// Each module becomes a function that returns what it exports, so names can't clash.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (name) => readFileSync(new URL(`src/${name}`, import.meta.url), 'utf8');
const IMPORT = /^import \{([^}]+)\} from '\.\/([\w-]+)\.js';\n/gm;
const EXPORT = /^export (?=(?:const|function|class) (\w+))/gm;

const modules = new Map(); // in the order they need to run
function add(name) {
  if (modules.has(name)) return;
  const source = read(`${name}.js`);
  for (const [, , needed] of source.matchAll(IMPORT)) add(needed);
  const names = [...source.matchAll(EXPORT)].map(([, exported]) => exported);
  const code = source
    .replace(IMPORT, (_, wanted, from) => `const {${wanted}} = modules.${from};\n`)
    .replace(EXPORT, '');
  if (/^(import|export) /m.test(code)) throw new Error(`build.mjs can't handle an import or export in ${name}.js`);
  modules.set(name, `modules.${name} = (() => {\n${code}return { ${names.join(', ')} };\n})();\n`);
}
add('main');

const script = `const modules = {};\n${[...modules.values()].join('\n')}`;
if (script.includes('</script')) throw new Error('The code must not contain "</script"');
const page = read('index.html')
  .replace('<link rel="stylesheet" href="style.css">', () => `<style>\n${read('style.css')}</style>`)
  .replace('<script type="module" src="main.js"></script>', () => `<script type="module">\n${script}</script>`);
if (/src="main\.js"|href="style\.css"/.test(page)) throw new Error('index.html has changed, so build.mjs needs updating');

const shareable = process.argv.indexOf('--shareable');
if (shareable !== -1) {
  const out = process.argv[shareable + 1];
  if (!out) throw new Error('--shareable needs the file to write');
  writeFileSync(out, page);
  console.log(`${out}: ${Math.round(page.length / 1024)} KB, without the BIOS tables`);
  process.exit(0);
}

// the BIOS's own number tables go in the page, so it works on its own
const { edges, weights, curve } = JSON.parse(readFileSync(new URL('../tables.json', import.meta.url), 'utf8'));
const tables = `<script>globalThis.ORIGINAL_TABLES = ${JSON.stringify({ edges, weights, curve })};</script>\n`;
const full = page.replace('<script type="module">', () => `${tables}<script type="module">`);
const out = process.argv[2] ?? fileURLToPath(new URL('soundscope.html', import.meta.url));
writeFileSync(out, full);
console.log(`${out}: ${Math.round(full.length / 1024)} KB, with the BIOS tables`);
