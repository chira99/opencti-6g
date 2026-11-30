import { BUS_TOPICS } from '../../config/conf';
import { createEntity } from '../../database/middleware';
import { notify } from '../../database/redis';
import { ABSTRACT_STIX_CYBER_OBSERVABLE } from '../../schema/general';
import type { AuthContext, AuthUser } from '../../types/user';
import { ENTITY_TYPE_SSTIX_OBSERVATION, SSTIX_E03_ATTRIBUTE } from './sstix-names';

// Stores an sstix-observation. Everything that decides what is stored is in the write
// path (sstix-carrier.ts and sstix-observation.ts), which every creation goes through.
// Only the properties named here are taken from the input: the internal x_sstix_*
// attributes cannot be set from outside.
export interface SstixObservationAddInput {
  x_sstix_e03: unknown;
  objectMarking?: string[] | null;
  objectLabel?: string[] | null;
  objectOrganization?: string[] | null;
  externalReferences?: string[] | null;
  update?: boolean | null;
}

export const addSstixObservation = async (context: AuthContext, user: AuthUser, input: SstixObservationAddInput) => {
  const observationInput = {
    [SSTIX_E03_ATTRIBUTE]: input.x_sstix_e03,
    objectMarking: input.objectMarking,
    objectLabel: input.objectLabel,
    objectOrganization: input.objectOrganization,
    externalReferences: input.externalReferences,
    update: input.update,
  };
  const created = await createEntity(context, user, observationInput, ENTITY_TYPE_SSTIX_OBSERVATION);
  return notify(BUS_TOPICS[ABSTRACT_STIX_CYBER_OBSERVABLE].ADDED_TOPIC, created, user);
};
