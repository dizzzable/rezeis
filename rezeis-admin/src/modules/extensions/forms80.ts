import { z } from 'zod';
import type { PrismaService } from '../../common/prisma/prisma.service';
import type { Form80 } from './platform-spec50';
import type { formAction80 } from './form-command80';
import { validAttachment80 } from './extension-png';
import { derived80, open80, seal80 } from './private80';
import { locked35, paused35, principal35, type Active35, type Tx35 } from './game35-shared';
import { facts35 } from './game35-ledger';
import { eligible35, needsSub35 } from './policy35';
import { recovery } from './extension-operations';
import { schemaId35 } from './runtime40';
import { policy50 } from './platform-data50';
import { request70, reserve70 } from './integrations70';
import { reject50 } from './storage50-schema';

export function values80(form: Form80, values: Record<string, string>) {
  if (Object.keys(values).length !== form.fields.length) reject50();
  const args = form.fields.map((f) => {
    if (!Object.prototype.hasOwnProperty.call(values, f.name)) reject50();
    const s = values[f.name];
    if (!s && !f.required) return '';
    if (!s.trim()) reject50();
    if (f.type === 'image') {
      if (!validAttachment80(s)) reject50();
      return s;
    }
    if (
      s.length > 256 ||
      /[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(s) ||
      (f.type === 'integer' && (!/^-?(0|[1-9]\d{0,8})$/.test(s) || s === '-0')) ||
      (f.type === 'checkbox' && s !== 'true' && (s !== 'false' || f.required)) ||
      (f.type === 'select' && !f.options?.includes(s))
    )
      reject50();
    return s;
  });
  if (Buffer.byteLength(JSON.stringify(values)) > 48000) reject50();
  return args;
}

type Input = z.infer<typeof formAction80>;
type Item = {
  clarify: string | null;
  id: string;
  form: string;
  state: string;
  delivery: string;
  created: Date;
};
const payloadKey = (
  key: string,
  id: string,
  revision: number,
  player: string,
  form: string,
  request: string,
) => derived80(key, 'form', [id, revision, player, form, request]);

export async function forms80(db: PrismaService, key: string, game: Active35, userId: string, input: Input) {
  const { id, revision, sequence, command: cmd } = input;
  const full = game.spec.platform?.fullstack;
  const forms = full?.forms;
  const workflow = game.spec.sdk90 === true;
  if (!workflow && (cmd.type === 'receipt' || (cmd.type === 'submit' && cmd.replaces))) reject50();
  if (!forms || game.row.generation !== revision || !game.row.grants.includes('fullstack.forms')) reject50();
  async function check(tx: Tx35) {
    await locked35(tx, game);
    if (recovery()) reject50();
    const access = await tx.settings.findUnique({ where: { id: 1 }, select: { accessMode: true } });
    if (access?.accessMode === 'RESTRICTED' || access?.accessMode === 'PURCHASE_BLOCKED') reject50();
    const player = await tx.extensionPlayer.findFirst({
      where: {
        installationId: id,
        generation: revision,
        userId,
        sequence,
        schemaId: schemaId35(game.spec),
        user: { isBlocked: false, anonymizedAt: null },
      },
    });
    if (!player) reject50();
    const policy = await policy50(tx, game);
    if (!policy.caps) reject50();
    const f = await facts35(tx, game, userId, player.subscriptionId, new Date());
    const allowed =
      f &&
      (!needsSub35(game.spec, game.policy) || f.active) &&
      !eligible35(game.spec, game.policy, f, 0) &&
      !(await paused35(tx, id));
    const host = (route?: string) =>
      route && !policy.disabled.includes(route)
        ? (policy.caps?.origins?.find((t) => t.alias === route)?.host ?? null)
        : null;
    return { player, policy, allowed, host };
  }
  const task = await db.$transaction(async (tx) => {
    const { player, policy, allowed, host } = await check(tx);
    if (cmd.type === 'withdraw') {
      const changed = await tx.$executeRaw`UPDATE extension_submissions80 SET state='withdrawn',payload=NULL,clarification=NULL
        WHERE request_id=${cmd.requestId} AND player_id=${player.id} AND installation_id=${id} AND generation=${revision} AND state='pending'`;
      if (!changed) reject50();
      return;
    }
    if (cmd.type !== 'submit') return;
    const form = forms.find((t) => t.id === cmd.form);
    if (!allowed || !form || host(form.route) !== cmd.host || (form.route && !cmd.host)) reject50();
    const args = values80(form, cmd.values);
    // Bind replays to the same player, package generation, content and recipient.
    const digest = workflow
      ? derived80(key, 'submission', [
          id,
          revision,
          player.id,
          form.id,
          cmd.requestId,
          cmd.host,
          cmd.replaces ?? null,
          args,
        ])
      : null;
    if (digest) {
      const [old] = await tx.$queryRaw<{ same: boolean }[]>`SELECT receipt_digest=${digest} AS same
        FROM extension_submissions80 WHERE request_id=${cmd.requestId} AND player_id=${player.id}
          AND installation_id=${id} AND generation=${revision} AND created_at>now()-interval '30 days'`;
      if (old) {
        if (!old.same) reject50();
        return;
      }
    }
    // A stopped cleanup worker must not leave the unique pending slot occupied
    // by an invisible, expired request.
    await tx.$executeRaw`DELETE FROM extension_submissions80 WHERE installation_id=${id}
      AND created_at<=now()-interval '30 days'`;
    const [count] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM extension_submissions80
      WHERE player_id=${player.id} AND created_at>now()-interval '24 hours'`;
    const [cap] = await tx.$queryRaw<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM extension_submissions80 WHERE installation_id=${id}`;
    if (count.n >= 12 || cap.n >= 5000) reject50();
    const payload = seal80(
      payloadKey(key, id, revision, player.id, form.id, cmd.requestId),
      Buffer.from(JSON.stringify(cmd.values)),
    );
    let reviewer: string | null = null;
    if (cmd.replaces) {
      const [prior] = await tx.$queryRaw<{ reviewer: string | null }[]>`UPDATE extension_submissions80
        SET state='withdrawn',payload=NULL,clarification=NULL WHERE request_id=${cmd.replaces}
        AND player_id=${player.id} AND installation_id=${id} AND generation=${revision}
        AND form_id=${form.id} AND clarification IS NOT NULL AND state='pending'
        AND created_at>now()-interval '30 days' RETURNING reviewer_id AS reviewer`;
      if (!prior) reject50();
      reviewer = prior.reviewer;
    }
    await tx.$executeRaw`INSERT INTO extension_submissions80
      (request_id,installation_id,generation,player_id,form_id,state,delivery,payload,receipt_digest,replaces,reviewer_id)
      VALUES (${cmd.requestId},${id},${revision},${player.id},${form.id},'pending',${form.route ? 'unconfirmed' : 'local'},${payload},${digest},${cmd.replaces ?? null},${reviewer})`;
    if (!form.route) return;
    const route = form.route;
    const target = full?.integrations?.find((r) => r.route === route);
    const sealed = policy.caps?.apiKey;
    const grant = {
      installationId: id,
      generation: revision,
      principal: principal35(id, userId),
      token: cmd.requestId,
    };
    if (
      !target ||
      !cmd.host ||
      !sealed ||
      !game.row.grants.includes('fullstack.integrations') ||
      !(await reserve70(tx, grant, route, policy.quota))
    )
      reject50();
    return { target, sealed, grant, args, host: cmd.host, request: cmd.requestId, player: player.id };
  });
  if (task) {
    const current = () =>
      db.$transaction(async (tx) => {
        const c = await check(tx);
        if (
          !c.allowed ||
          c.player.id !== task.player ||
          c.policy.caps?.apiKey !== task.sealed ||
          c.host(task.target.route) !== task.host
        )
          return false;
        const [row] =
          (await tx.$queryRaw`SELECT 1 FROM extension_submissions80 WHERE request_id=${task.request} AND state='pending'`) as unknown[];
        return !!row;
      });
    const ok = await request70(task.target, task.args, key, task.sealed, task.host, task.grant, current);
    if (ok)
      await db.$executeRaw`UPDATE extension_submissions80 SET delivery='delivered' WHERE request_id=${task.request} AND state='pending'`;
  }
  return db.$transaction(async (tx) => {
    const { player, allowed, host } = await check(tx);
    const lookup = cmd.type === 'receipt' || (workflow && cmd.type === 'submit') ? cmd.requestId : null;
    const rows = await tx.$queryRaw<
      Item[]
    >`SELECT request_id AS id,form_id AS form,state,delivery,created_at AS created,clarification AS clarify
      FROM extension_submissions80 WHERE player_id=${player.id} AND installation_id=${id} AND generation=${revision}
      AND created_at>now()-interval '30 days'
      ORDER BY (request_id=${lookup}) DESC, (state='pending') DESC, created_at DESC, request_id LIMIT 24`;
    return {
      accountId: userId,
      id,
      revision,
      sequence,
      forms: forms.flatMap(({ route, ...form }) =>
        !allowed || (route && !host(route)) ? [] : [{ ...form, host: host(route) }],
      ),
      ...(workflow && { workflow: true as const }),
      ...(workflow &&
        allowed &&
        full?.receipts &&
        game.row.grants.includes('fullstack.receipts') && { share: true as const }),
      requests: rows.map(({ clarify, ...r }) => ({
        ...r,
        created: r.created.toISOString(),
        ...(workflow && {
          expires: new Date(r.created.getTime() + 30 * 86400000).toISOString(),
          receipt: derived80(key, 'receipt', [
            id,
            revision,
            player.id,
            r.id,
            r.form,
            r.state,
            r.delivery,
            r.created.toISOString(),
            clarify,
          ]).toString('hex'),
          ...(r.state === 'pending' && clarify && { clarify }),
        }),
      })),
    };
  });
}

const name90 = z.string().regex(/^[a-z][a-zA-Z0-9]{0,31}$/);
export const filter90 = z.strictObject({
  generation: z.int().positive(),
  page: z.int().min(0).max(499),
  form: name90.optional(),
  state: z.enum(['pending', 'clarify', 'accepted', 'declined', 'withdrawn']).optional(),
  owner: z.enum(['mine', 'vacant']).optional(),
  expiresInDays: z.int().min(1).max(30).optional(),
  requestId: z.uuid().optional(),
});
export const review80 = z.strictObject({
  generation: z.int().positive(),
  requestId: z.uuid(),
  state: z.enum(['accepted', 'declined', 'claim', 'release', 'clarify']),
  field: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,30}$/)
    .optional(),
  confirm: z.literal(true),
});
export async function inbox80(
  tx: Tx35,
  key: string,
  id: string,
  generation: number,
  forms: Form80[],
  input: z.infer<typeof filter90>,
  actor: string,
) {
  const rows = await tx.$queryRaw<
    (Item & {
      assignment: 'mine' | 'other' | 'vacant';
      assigned: boolean;
      replaces: string | null;
      player: string;
      payload: Uint8Array | null;
    })[]
  >`
    SELECT request_id AS id,form_id AS form,state,delivery,created_at AS created,player_id AS player,payload,
      clarification AS clarify,replaces,reviewer_id IS NOT NULL AS assigned,
      CASE WHEN reviewer_id=${actor} THEN 'mine'
        WHEN NOT EXISTS (SELECT 1 FROM admin_users WHERE id=reviewer_id AND role='DEV' AND is_active)
          THEN 'vacant' ELSE 'other' END AS assignment
    FROM extension_submissions80 WHERE installation_id=${id} AND generation=${generation}
      AND created_at>now()-interval '30 days'
      AND (${input.requestId ?? null}::text IS NULL OR request_id=${input.requestId ?? null})
      AND (${input.form ?? null}::text IS NULL OR form_id=${input.form ?? null})
      AND (${input.state ?? null}::text IS NULL OR
        CASE WHEN state='pending' AND clarification IS NOT NULL THEN 'clarify' ELSE state END=${input.state ?? null})
      AND (${!input.owner} OR CASE WHEN ${input.owner === 'mine'} THEN reviewer_id=${actor}
        ELSE NOT EXISTS (SELECT 1 FROM admin_users WHERE id=reviewer_id AND role='DEV' AND is_active) END)
      AND created_at<=now() - ${30 - (input.expiresInDays ?? 30)}::int*interval '1 day'
    ORDER BY (state='pending') DESC, created_at DESC, request_id LIMIT 11 OFFSET ${input.page * 10}`;
  return {
    more: rows.length > 10,
    items: rows.slice(0, 10).map(({ player, payload, assigned, ...rest }) => {
      // The former reviewer lost their role. A new DEV must explicitly claim
      // the request before a decision. Never return the former reviewer's ID.
      const row = assigned && rest.assignment === 'vacant' && rest.state === 'pending'
        ? { ...rest, requiresClaim: true }
        : rest;
      if (!payload) return { ...row, values: null };
      const form = forms.find((t) => t.id === row.form);
      if (!form) reject50();
      const values = JSON.parse(
        open80(payloadKey(key, id, generation, player, row.form, row.id), payload).toString('utf8'),
      );
      values80(form, values);
      return { ...row, values: values as Record<string, string> };
    }),
  };
}
