import { registerGraphqlSchema } from '../../graphql/schema';
import type { AuthContext, AuthUser } from '../../types/user';
import {
  SSTIX_BINDING_FIRST_SEEN_ATTRIBUTE,
  SSTIX_BINDING_INCOMING_ID_ATTRIBUTE,
  SSTIX_BINDING_INCOMING_TYPE_ATTRIBUTE,
  SSTIX_BINDING_LAST_SEEN_ATTRIBUTE,
  SSTIX_BINDING_MATCHES_ATTRIBUTE,
  SSTIX_BINDING_OUTCOME_ATTRIBUTE,
  SSTIX_BINDING_SEEN_COUNT_ATTRIBUTE,
} from './sstix-binding';
import { deleteSstixUnresolvedBinding, findSstixUnresolvedBindings } from './sstix-binding-domain';
import { sstixExchangeBundleByIds } from './sstix-bundle-domain';
import { sstixWaitingLinks } from './sstix-links';
import { SSTIX_E01_ATTRIBUTE, SSTIX_E02_ATTRIBUTE, SSTIX_E03_ATTRIBUTE } from './sstix-names';
import { addSstixObservation, type SstixObservationAddInput } from './sstix-observation-domain';
import sstixTypeDefs from './sstix.graphql';

// A payload is stored as canonical JSON text and returned as a JSON value
const payloadResolver = (attribute: string) => (entity: Record<string, any>) => {
  const stored = entity[attribute];
  return typeof stored === 'string' && stored.length > 0 ? JSON.parse(stored) : null;
};

const carrierResolvers = {
  [SSTIX_E02_ATTRIBUTE]: payloadResolver(SSTIX_E02_ATTRIBUTE),
};

const noteResolvers = {
  [SSTIX_E01_ATTRIBUTE]: payloadResolver(SSTIX_E01_ATTRIBUTE),
};

// The other fields of an observation are resolved by the StixCyberObservable interface
const observationResolvers = {
  [SSTIX_E03_ATTRIBUTE]: payloadResolver(SSTIX_E03_ATTRIBUTE),
};

// A stored attribute of the unresolved binding record under its field name
const bindingField = (attribute: string) => (record: Record<string, any>) => record[attribute] ?? null;

const bindingResolvers = {
  incoming_id: bindingField(SSTIX_BINDING_INCOMING_ID_ATTRIBUTE),
  incoming_type: bindingField(SSTIX_BINDING_INCOMING_TYPE_ATTRIBUTE),
  matches: (record: Record<string, any>) => payloadResolver(SSTIX_BINDING_MATCHES_ATTRIBUTE)(record) ?? [],
  outcome: bindingField(SSTIX_BINDING_OUTCOME_ATTRIBUTE),
  first_seen: bindingField(SSTIX_BINDING_FIRST_SEEN_ATTRIBUTE),
  last_seen: bindingField(SSTIX_BINDING_LAST_SEEN_ATTRIBUTE),
  seen_count: bindingField(SSTIX_BINDING_SEEN_COUNT_ATTRIBUTE),
};

const sstixResolvers = {
  Infrastructure: carrierResolvers,
  Individual: carrierResolvers,
  Organization: carrierResolvers,
  Sector: carrierResolvers,
  System: carrierResolvers,
  Note: noteResolvers,
  SstixObservation: observationResolvers,
  SstixUnresolvedBinding: bindingResolvers,
  Query: {
    sstixUnresolvedBindings: (_: unknown, { first }: { first?: number | null }, context: AuthContext) => {
      return findSstixUnresolvedBindings(context, context.user as AuthUser, first);
    },
    sstixExchangeBundle: (_: unknown, { ids }: { ids: string[] }, context: AuthContext) => {
      return sstixExchangeBundleByIds(context, context.user as AuthUser, ids);
    },
    sstixWaitingLinks: (_: unknown, __: unknown, context: AuthContext) => {
      return sstixWaitingLinks(context);
    },
  },
  Mutation: {
    sstixUnresolvedBindingDelete: (_: unknown, { id }: { id: string }, context: AuthContext) => {
      return deleteSstixUnresolvedBinding(context, context.user as AuthUser, id);
    },
    sstixObservationAdd: (_: unknown, { input }: { input: SstixObservationAddInput }, context: AuthContext) => {
      return addSstixObservation(context, context.user as AuthUser, input);
    },
  },
};

registerGraphqlSchema({
  schema: sstixTypeDefs,
  resolver: sstixResolvers,
});
