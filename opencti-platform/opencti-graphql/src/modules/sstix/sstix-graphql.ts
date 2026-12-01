import { registerGraphqlSchema } from '../../graphql/schema';
import type { AuthContext, AuthUser } from '../../types/user';
import { sstixExchangeBundleByIds } from './sstix-bundle-domain';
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

const sstixResolvers = {
  Infrastructure: carrierResolvers,
  Individual: carrierResolvers,
  Organization: carrierResolvers,
  Sector: carrierResolvers,
  System: carrierResolvers,
  Note: noteResolvers,
  SstixObservation: observationResolvers,
  Query: {
    sstixExchangeBundle: (_: unknown, { ids }: { ids: string[] }, context: AuthContext) => {
      return sstixExchangeBundleByIds(context, context.user as AuthUser, ids);
    },
  },
  Mutation: {
    sstixObservationAdd: (_: unknown, { input }: { input: SstixObservationAddInput }, context: AuthContext) => {
      return addSstixObservation(context, context.user as AuthUser, input);
    },
  },
};

registerGraphqlSchema({
  schema: sstixTypeDefs,
  resolver: sstixResolvers,
});
