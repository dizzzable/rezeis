import assert from 'node:assert/strict';
import { it } from 'node:test';
import { conflicts } from '../src/modules/extensions/extension-operations';
import { input35 } from '../src/modules/extensions/game35-shared';
import { CATALOG_GRANT, CATALOG_LIMIT } from '../src/modules/extensions/catalog70';

it('separates twenty-four SDK 7 installations from the four legacy launch slots', () => {
  const grant = ['ui.cabinet.profile','runtime.home','runtime.admin'];
  const row = (n:number, catalog:boolean) => ({id:'id'+n, extensionId:'app'+n, grants:catalog?[...grant,CATALOG_GRANT]:grant});
  const old = Array.from({length:4},(_,i)=>row(i,false));
  const apps = Array.from({length:24},(_,i)=>row(i+4,true));
  assert.equal(CATALOG_LIMIT,24);
  assert.deepEqual(conflicts(grant,apps),[]);
  assert.deepEqual(conflicts([...grant,CATALOG_GRANT],old),[]);
  assert.equal(conflicts(grant,[...old,...apps])[0].used,4);
  assert.equal(conflicts([...grant,CATALOG_GRANT],[...old,...apps])[0].used,24);
  assert.deepEqual(conflicts([...grant,CATALOG_GRANT],[...old,...apps],apps[0].id),[]);
});

it('separates catalog metadata from opening a single installation and revision', () => {
  const open = {action:'open',id:'8f11c661-bb6d-466e-a791-bd907b2171e9',revision:4};
  assert.deepEqual(input35.parse(open),open);
  assert.deepEqual(input35.parse({action:'catalog'}),{action:'catalog'});
  for(const payload of [{action:'catalog',userId:'other'}, {...open,revision:0}, {...open,js:'anything'},
    {...open,origin:'https://example.test'}, {...open,id:'missing'}, {...open,move:2}]) {
    assert.equal(input35.safeParse(payload).success,false);
  }
});
