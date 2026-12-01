/** 1 Dec (migration 053): Commercials and Documentation are departments of their own; Documentation members take its divisions;
 *  "Operations (general)" is only a catch-all — switched off when empty, its shipments go to the Sea / Air / Land teams. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, pool, q } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { updateUser } from '../src/server/team';
import { routeFor } from '../src/server/handlers';

let admin: Actor;
before(async () => { await resetDb(); admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!; });

test('Commercials and Documentation are their own departments, not under Operations', async () => {
  const d = await q(`select code, name, side from departments where code in ('commercial', 'documentations') order by code`);
  assert.deepEqual(d.map((x: any) => [x.code, x.name, x.side]), [['commercial', 'Commercials', 'commercial'], ['documentations', 'Documentation', 'documentation']]);
  const sam = await mkUser(admin, 'Sam Sales', 'sales');
  const dina = await mkUser(admin, 'Dina Docs', 'documentation_executive');
  assert.deepEqual([sam.department_side, dina.department_side], ['commercial', 'documentation']);
});

test('Documentation members take its own divisions; Commercials keep Imports / Exports / Cross Trade', async () => {
  const dina = await mkUser(admin, 'Dora Docs', 'documentation_executive');
  await updateUser(admin, dina.id, { division: 'land_handler' });
  assert.equal((await one('select division from users where id = $1', [dina.id])).division, 'land_handler');
  await assert.rejects(updateUser(admin, dina.id, { division: 'imports' }), /Import Handler, Export Handler, Land Handler or PRO/);
  const cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  await assert.rejects(updateUser(admin, cora.id, { division: 'pro' }), /Imports, Exports or Cross Trade/);
});

test('"Operations (general)" was empty: its catch-all shipments go to the Sea / Air / Land teams', async () => {
  const db = pool();
  assert.deepEqual([(await routeFor(db, 'import', 'other'))?.code, (await routeFor(db, 'export', null))?.code, (await routeFor(db, 'import', 'courier'))?.code, (await routeFor(db, 'domestic', null))?.code],
    ['sea_import', 'sea_export', 'air_import', 'land_import']);
});
