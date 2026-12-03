import { FunctionalError } from '../../config/errors';
import { deleteElementById } from '../../database/middleware';
import { pageEntitiesConnection, storeLoadById } from '../../database/middleware-loader';
import { OrderingMode } from '../../generated/graphql';
import type { BasicStoreEntity } from '../../types/store';
import type { AuthContext, AuthUser } from '../../types/user';
import { SSTIX_BINDING_LAST_SEEN_ATTRIBUTE } from './sstix-binding';
import { ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING } from './sstix-names';

// Reading and removing unresolved binding records (sstix-binding.ts). The records are
// written by the import; there is no way to create or edit one through the API.

export const SSTIX_UNRESOLVED_BINDINGS_DEFAULT = 100;
export const SSTIX_UNRESOLVED_BINDINGS_MAX = 500;

// The records, the one seen last first
export const findSstixUnresolvedBindings = async (context: AuthContext, user: AuthUser, first?: number | null): Promise<BasicStoreEntity[]> => {
  const size = Math.min(Math.max(first ?? SSTIX_UNRESOLVED_BINDINGS_DEFAULT, 1), SSTIX_UNRESOLVED_BINDINGS_MAX);
  const page = await pageEntitiesConnection<BasicStoreEntity>(context, user, [ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING], {
    first: size,
    orderBy: SSTIX_BINDING_LAST_SEEN_ATTRIBUTE,
    orderMode: OrderingMode.Desc,
  });
  return page.edges.map((edge) => edge.node);
};

// Removes one record, for instance once somebody has decided what the matched objects are.
// The same incoming object matching the same stored objects again stores a new record.
export const deleteSstixUnresolvedBinding = async (context: AuthContext, user: AuthUser, id: string): Promise<string> => {
  const stored = await storeLoadById(context, user, id, ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING);
  if (!stored) {
    throw FunctionalError('The unresolved binding record cannot be found', { id });
  }
  await deleteElementById(context, user, stored.internal_id, ENTITY_TYPE_SSTIX_UNRESOLVED_BINDING);
  return id;
};
