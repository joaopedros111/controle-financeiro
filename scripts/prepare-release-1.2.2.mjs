import { readFile, writeFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const root = 'published-site';
const old = '1.2.1', next = '1.2.2';
const digest = b => ({bytes:b.length,sha256:createHash('sha256').update(b).digest('hex')});
const walk = async (dir, prefix='') => {
  const out=[];
  for(const e of await readdir(dir,{withFileTypes:true})){
    const p=prefix+e.name;
    if(e.isDirectory()) out.push(...await walk(join(dir,e.name),p+'/'));
    else if(e.isFile()) out.push(p);
    else throw Error('Unexpected entry '+p);
  }
  return out.sort();
};
const names=await walk(root);
const version=JSON.parse(await readFile(join(root,'version.json'),'utf8')).version;
assert.ok([old,next].includes(version),'Unexpected starting version');
const swPath=join(root,'sw.js');
let sw=await readFile(swPath,'utf8');
const pattern=/const INTEGRIDADE_RELEASE = (\{[^\n]+\});/;
const match=sw.match(pattern);
assert.ok(match,'Missing integrity map');
const map=JSON.parse(match[1]);
// Poda chaves de arquivos que não existem mais antes de conferir a contagem.
for(const key of Object.keys(map)) if(key!=='./' && !names.includes(key.slice(2))) delete map[key];
assert.equal(new Set(Object.keys(map).filter(k=>k!=='./')).size,names.length-1);
for(const name of names){
  if(name==='sw.js'|| !/\.(?:js|css|html|json|webmanifest|svg)$/.test(name)) continue;
  const p=join(root,name), before=await readFile(p,'utf8'), after=before.replaceAll('_release='+old,'_release='+next).replace('"version": "'+old+'"','"version": "'+next+'"').replace('content="'+old+'"','content="'+next+'"');
  if(before!==after) await writeFile(p,after);
}
for(const key of Object.keys(map)){
  assert.ok(key==='./'||names.includes(key.slice(2)));
  map[key]=digest(await readFile(join(root,key==='./'?'index.html':key.slice(2))));
}
sw=sw.replace(pattern,'const INTEGRIDADE_RELEASE = '+JSON.stringify(map)+';').replace('VERSAO_SERVICE_WORKER = "'+old+'"','VERSAO_SERVICE_WORKER = "'+next+'"').replace('PREFIXO_CACHE + "v58"','PREFIXO_CACHE + "v59"');
assert.ok(sw.includes('PREFIXO_CACHE + "v59"'));
assert.ok(sw.includes('VERSAO_SERVICE_WORKER = "1.2.2"'));
await writeFile(swPath,sw);
const lines=[];
for(const name of names) lines.push(digest(await readFile(join(root,name))).sha256+'  ./'+name);
await writeFile('release-'+next+'.sha256',lines.join('\n')+'\n');
assert.equal(JSON.parse(await readFile(join(root,'version.json'),'utf8')).version,next);
console.log('Release '+next+' preparada: '+names.length+' arquivos');
