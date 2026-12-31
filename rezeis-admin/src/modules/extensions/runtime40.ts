import type { ExtensionPlayer } from '@prisma/client';
import type { Business35, Event35, Runtime40 } from './business35';
import { day, intDay, principal35, type Tx35 } from './game35-shared';

// Old games were allowed to copy user and subscription facts into private
// memory. A new game must never expose that memory to another player or to JS.
export function schemaId35(spec: Business35) {
  return spec.schema + (spec.platform ? (spec.runtime?.rooms ? 3_000_000 : 4_000_000) : !spec.runtime ? 0 : spec.runtime.rooms ? 1_000_000 : 2_000_000);
}

type Move = { values?: number[]; roomVersion?: number };
type Room = { id: number; version: number; values: number[] };
type Context = { room: Room | null; lastMoveAt: number | null; serverNow: number };
const max = 2_147_483_647;

export function validMove40(runtime: Runtime40 | undefined, cmd: Move) {
  if (!runtime) return cmd.values === undefined && cmd.roomVersion === undefined;
  const { values = [], roomVersion } = cmd;
  return (runtime.rooms
    ? roomVersion !== undefined && Number.isInteger(roomVersion) && roomVersion >= 0 && roomVersion < max
    : roomVersion === undefined) &&
    runtime.inputs.length === values.length && runtime.inputs.every(({ min, max }, i) =>
      Number.isInteger(values[i]) && values[i] >= min && values[i] <= max);
}

// Choosing the room is a host decision. No user ID, guest logins or player
// identifiers leave the host. A leave/rejoin cannot be used to switch rooms.
async function room40(db: Tx35, player: ExtensionPlayer, rooms: number, principal: string): Promise<Room | null> {
  if (!rooms) return null;
  const id = 1 + Number.parseInt(principal.slice(0, 8), 16) % rooms;
  const stored = await db.extensionGameRoom.findUnique({
    where: { installationId_room: { installationId: player.installationId, room: id } },
  });
  return stored?.generation === player.generation
    ? { id, version: stored.version, values: stored.values }
    : { id, version: 0, values: Array(8).fill(0) };
}

export async function context40(db: Tx35, runtime: Runtime40, player: ExtensionPlayer): Promise<Context> {
  const { installationId, userId } = player;
  const principal = principal35(installationId, userId);
  const last = await db.extensionGameEntry.findFirst({
    where: { installationId, principal, playerId: player.id, event: 'move', status: 'applied',
      token: { startsWith: 'move:' } },
    orderBy: [{ createdAt: 'desc' }, { sequence: 'desc' }], select: { createdAt: true },
  });
  return {
    room: await room40(db, player, runtime.rooms, principal),
    lastMoveAt: last?.createdAt.getTime() ?? null, serverNow: Date.now(),
  };
}

export async function view40(db: Tx35, runtime: Runtime40, player: ExtensionPlayer | null, known: boolean) {
  const { tournament, ...app } = runtime;
  if (!player) return {
    ...app, js: '', html: '', css: '', room: null, inventoryValues: [], serverNow: Date.now(), lastMoveAt: null,
  };
  const inventoryValues = Array.from({ length: runtime.inventory }, (_, i) => player.values[3 + i] ?? 0);
  // Skip only immutable bytes, and only after checking active membership.
  // State, room data and remaining budget are always refreshed by the host.
  return { ...app, ...(tournament && { tournament }), inventoryValues, ...await context40(db, runtime, player),
    ...(known && { unchanged: true as const, js: '', html: '', css: '' }) };
}

// A module sees exactly the accepted inputs and trusted host clock. Only
// slots 0..39 persist per player. Writes into the fact block are discarded.
export function prepare40(storage: number[], values: number[], context: Context, attempts: number, event: Event35 | null) {
  const { serverNow, lastMoveAt, room } = context;
  storage.fill(0, 40);
  if (room) storage.splice(40, 8, ...room.values);
  storage.splice(48, values.length, ...values);
  storage[56] = intDay(new Date(serverNow));
  storage[57] = serverNow % day;
  storage[58] = lastMoveAt === null ? -1 : Math.max(0, Math.min(max, serverNow - lastMoveAt));
  storage[59] = attempts;
  storage[60] = room?.id ?? 0;
  storage[61] = room?.version ?? 0;
  storage[62] = values.length;
  storage[63] = event === 'referral' ? 1 : 0;
}

export function preview40(runtime: Runtime40, storage: number[], event: Event35 | null, input: Move & {
  roomStorage?: number[]; roomId?: number; elapsedMs?: number; attempts: number;
}) {
  const values = input.values ?? (event ? [] : runtime.inputs.map(r => Math.min(r.max, Math.max(r.min, 0))));
  const room = runtime.rooms ? {
    values: input.roomStorage ?? Array(8).fill(0), id: input.roomId ?? 1, version: input.roomVersion ?? 0,
  } : null;
  if (room ? room.id > runtime.rooms
    : input.roomStorage !== undefined || input.roomId !== undefined || input.roomVersion !== undefined) return false;
  if (event ? values.length || room : !validMove40(runtime, { values, roomVersion: room?.version })) return false;
  const serverNow = Date.now();
  const elapsed = input.elapsedMs ?? -1;
  prepare40(storage, values, { room, serverNow, lastMoveAt: elapsed < 0 ? null : serverNow - elapsed }, input.attempts, event);
  return true;
}

// Call under the same installation lock as economy writes. The module was
// run outside the transaction. A concurrent change makes this result stale.
export async function current40(tx: Tx35, runtime: Runtime40, player: ExtensionPlayer, seen: Context, now: Date) {
  if (intDay(now) !== intDay(new Date(seen.serverNow)) || now.getTime() < seen.serverNow) return false;
  const live = await context40(tx, runtime, player);
  return seen.lastMoveAt === live.lastMoveAt && seen.room?.version === live.room?.version;
}

export async function saveRoom40(tx: Tx35, player: ExtensionPlayer, room: Room, values: number[]) {
  const key = { installationId: player.installationId, room: room.id };
  const data = { generation: player.generation, version: room.version + 1, values };
  await tx.extensionGameRoom.upsert({
    where: { installationId_room: key }, create: { ...key, ...data }, update: data,
  });
}
