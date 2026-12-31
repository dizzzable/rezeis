import type { PrismaService } from '../../common/prisma/prisma.service';
import { CATALOG_GRANT } from './catalog70';
import { recovery } from './extension-operations';

export type FavoriteCommand = { action:'favorites' } |
  { action:'favorite'; id:string; revision:number; enabled:boolean };
type Card = { id:string; revision:number; places:readonly string[] };

// The caller supplies the same verified catalog as the public reader. Never
// derive visibility from a saved preference or return stale generations.
export async function favorites80(db: PrismaService, userId:string, cards:readonly Card[], command:FavoriteCommand) {
  const visible = cards.filter(item => item.places.includes('profile'));
  if (recovery() || (command.action === 'favorite' &&
      !visible.some(item => item.id === command.id && item.revision === command.revision))) return null;

  return db.$transaction(async tx => {
    if (command.action === 'favorite') {
      const locked = await tx.$queryRaw<{id:string}[]>`SELECT id FROM extension_installations
        WHERE id = ${command.id} AND generation = ${command.revision} AND enabled AND NOT removed
          AND ${CATALOG_GRANT} = ANY(grants) FOR SHARE`;
      if (!locked.length) return null;
    }
    const user = await tx.user.findFirst({where:{id:userId, isBlocked:false, anonymizedAt:null},select:{id:true}});
    const policy = await tx.settings.findUnique({where:{id:1},select:{accessMode:true}});
    if (!user || recovery() || policy?.accessMode === 'RESTRICTED' || policy?.accessMode === 'PURCHASE_BLOCKED') return null;

    if (command.action === 'favorite') {
      const owner = {userId,installationId:command.id};
      const generation = command.revision;
      if (command.enabled) {
        await tx.extensionFavorite.upsert({
          where:{userId_installationId:owner},create:{...owner,generation},update:{generation},
        });
      } else {
        await tx.extensionFavorite.deleteMany({where:{...owner,generation}});
      }
    }
    const rows = visible.length ? await tx.extensionFavorite.findMany({
      where:{userId,OR:visible.map(({id,revision})=>({
        installationId:id,generation:revision,
        installation:{enabled:true,removed:false,generation:revision,grants:{has:CATALOG_GRANT}},
      }))},select:{installationId:true,generation:true},orderBy:{installationId:'asc'},
    }) : [];
    return {accountId:userId, items:rows.map(item=>({id:item.installationId,revision:item.generation}))};
  });
}
