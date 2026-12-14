import * as R from 'ramda';
import { Promise } from 'bluebird';
import { elPaginate, type PaginateOpts } from '../../database/engine';
import { isNotEmptyField, READ_STIX_DATA_WITH_INFERRED, READ_STIX_INDICES } from '../../database/utils';
import { ENTITY_TYPE_TAXII_COLLECTION, type BasicStoreEntityTaxiiCollection, type StoreEntityTaxiiCollection } from './taxiiCollection-types';
import { createEntity, deleteElementById, stixLoadByIds, updateAttribute } from '../../database/middleware';
import { fullEntitiesList, pageEntitiesConnection, storeLoadById } from '../../database/middleware-loader';
import { FunctionalError } from '../../config/errors';
import { delEditContext, notify, setEditContext } from '../../database/redis';
import conf, { BUS_TOPICS, isFeatureEnabled, SSTIX_FEATURE_FLAG } from '../../config/conf';
import { addFilter } from '../../utils/filtering/filtering-utils';
import { convertFiltersToQueryOptions } from '../../utils/filtering/filtering-resolution';
import { publishUserAction } from '../../listener/UserActionListener';
import { isUserHasCapability, MEMBER_ACCESS_RIGHT_VIEW, SETTINGS_SET_ACCESSES, SYSTEM_USER, TAXIIAPI_SETCOLLECTIONS } from '../../utils/access';
import { STIX_EXT_OCTI } from '../../types/stix-2-1-extensions';
import { ENTITY_TYPE_INGESTION_TAXII_COLLECTION } from '../ingestion/ingestion-types';
import { authorizedMembers } from '../../schema/attribute-definition';
import { STIX_CORE_RELATIONSHIPS } from '../../schema/stixCoreRelationship';
import { STIX_SIGHTING_RELATIONSHIP } from '../../schema/stixSightingRelationship';
import { ABSTRACT_STIX_OBJECT } from '../../schema/general';
import { TAXIIAPI } from '../user/user-domain';
import { validatePublicUserId } from './dataSharing-utils';
import type { AuthContext, AuthUser } from '../../types/user';
import type { EditContext, EditInput, QueryTaxiiCollectionsArgs, TaxiiCollectionAddInput } from '../../generated/graphql';
import type { BasicConnection, BasicStoreBase, BasicStoreEntity } from '../../types/store.d';
import { composeSstixTaxiiPage, sstixTaxiiCursorAfter, sstixTaxiiCursorHasDefinitions, sstixTaxiiCursorWithDefinitions, sstixTaxiiPagePlan } from '../sstix/sstix-taxii-page';

const MAX_TAXII_PAGINATION = conf.get('app:data_sharing:taxii:max_pagination_result') || 500;
const STIX_MEDIA_TYPE = 'application/stix+json;version=2.1';

// Taxii graphQL handlers
export const createTaxiiCollection = async (context: AuthContext, user: AuthUser, input: TaxiiCollectionAddInput) => {
  if (input.taxii_public && !isUserHasCapability(user, SETTINGS_SET_ACCESSES)) {
    throw FunctionalError('You must have the SETTINGS_SETACCESSES capability to create a public Taxii collection');
  }
  if (input.taxii_public && !input.taxii_public_user_id) {
    throw FunctionalError('A user must be configured when the Taxii collection is public');
  }
  if (input.taxii_public_user_id) {
    await validatePublicUserId(context, input.taxii_public_user_id);
  }
  const data = {
    authorized_authorities: [TAXIIAPI_SETCOLLECTIONS],
    ...input,
  };
  const { element, isCreation } = await createEntity(context, user, data, ENTITY_TYPE_TAXII_COLLECTION, { complete: true });
  if (isCreation) {
    await publishUserAction({
      user,
      event_type: 'mutation',
      event_scope: 'create',
      event_access: 'administration',
      message: `creates Taxii collection \`${input.name}\``,
      context_data: { id: element.id, entity_type: ENTITY_TYPE_TAXII_COLLECTION, input },
    });
  }
  return element;
};
export const findById = (context: AuthContext, user: AuthUser, collectionId: string) => {
  return storeLoadById<BasicStoreEntityTaxiiCollection>(context, user, collectionId, [ENTITY_TYPE_TAXII_COLLECTION, ENTITY_TYPE_INGESTION_TAXII_COLLECTION]);
};
export const findTaxiiCollectionPaginated = (context: AuthContext, user: AuthUser, args: QueryTaxiiCollectionsArgs) => {
  if (user && isUserHasCapability(user, TAXIIAPI)) {
    const options = { ...args, includeAuthorities: true };
    return pageEntitiesConnection<BasicStoreEntityTaxiiCollection>(context, user, [ENTITY_TYPE_TAXII_COLLECTION], options);
  }
  // No user specified, listing only public taxii collections
  const filters = addFilter(args?.filters, 'taxii_public', 'true');
  const publicArgs = { ...(args ?? {}), filters };
  return pageEntitiesConnection<BasicStoreEntityTaxiiCollection>(context, SYSTEM_USER, [ENTITY_TYPE_TAXII_COLLECTION], publicArgs);
};
export const taxiiCollectionEditField = async (context: AuthContext, user: AuthUser, collectionId: string, input: EditInput[]) => {
  const publicFields = ['taxii_public', 'taxii_public_user_id'];
  if (input.some((item) => publicFields.includes(item.key)) && !isUserHasCapability(user, SETTINGS_SET_ACCESSES)) {
    throw FunctionalError('You must have the SETTINGS_SETACCESSES capability to modify public Taxii collection settings');
  }
  const publicUserIdItem = input.find((item) => item.key === 'taxii_public_user_id');
  if (publicUserIdItem?.value?.[0]) {
    await validatePublicUserId(context, publicUserIdItem.value[0]);
  }
  const settingPublicTrue = input.find((item) => item.key === 'taxii_public' && item.value?.[0] === 'true');
  if (settingPublicTrue) {
    const existingCollection = await findById(context, user, collectionId);
    const effectiveUserId = publicUserIdItem?.value?.[0] ?? existingCollection?.taxii_public_user_id;
    if (!effectiveUserId) {
      throw FunctionalError('A user must be configured when the Taxii collection is public');
    }
  }
  const finalInput = input.map(({ key, value }) => {
    const item = { key, value };
    if (key === authorizedMembers.name) {
      item.value = value.map((id: string) => ({ id, access_right: MEMBER_ACCESS_RIGHT_VIEW }));
    }
    return item;
  });

  const { element } = await updateAttribute<StoreEntityTaxiiCollection>(context, user, collectionId, ENTITY_TYPE_TAXII_COLLECTION, finalInput);
  await publishUserAction({
    user,
    event_type: 'mutation',
    event_scope: 'update',
    event_access: 'administration',
    message: `updates \`${input.map((i) => i.key).join(', ')}\` for Taxii collection \`${element.name}\``,
    context_data: { id: collectionId, entity_type: ENTITY_TYPE_TAXII_COLLECTION, input },
  });
  return notify(BUS_TOPICS[ENTITY_TYPE_TAXII_COLLECTION].EDIT_TOPIC, element, user);
};
export const taxiiCollectionDelete = async (context: AuthContext, user: AuthUser, collectionId: string) => {
  const deleted = await deleteElementById<StoreEntityTaxiiCollection>(context, user, collectionId, ENTITY_TYPE_TAXII_COLLECTION);
  await publishUserAction({
    user,
    event_type: 'mutation',
    event_scope: 'delete',
    event_access: 'administration',
    message: `deletes Taxii collection \`${deleted.name}\``,
    context_data: { id: collectionId, entity_type: ENTITY_TYPE_TAXII_COLLECTION, input: deleted },
  });
  return collectionId;
};
export const taxiiCollectionCleanContext = async (context: AuthContext, user: AuthUser, collectionId: string) => {
  await delEditContext(user, collectionId);
  return storeLoadById(context, user, collectionId, ENTITY_TYPE_TAXII_COLLECTION).then((collectionToReturn) => {
    return notify(BUS_TOPICS[ENTITY_TYPE_TAXII_COLLECTION].EDIT_TOPIC, collectionToReturn, user);
  });
};
export const taxiiCollectionEditContext = async (context: AuthContext, user: AuthUser, collectionId: string, input: EditContext) => {
  await setEditContext(user, collectionId, input);
  return storeLoadById(context, user, collectionId, ENTITY_TYPE_TAXII_COLLECTION).then((collectionToReturn) => {
    return notify(BUS_TOPICS[ENTITY_TYPE_TAXII_COLLECTION].EDIT_TOPIC, collectionToReturn, user);
  });
};

// Taxii REST API helpers
const prepareManifestElement = async (data: BasicStoreEntity) => {
  return {
    id: data.standard_id,
    date_added: data.updated_at,
    version: data.updated_at,
    media_type: STIX_MEDIA_TYPE,
  };
};

// The most objects one response holds: the limit of the request, and never more than the platform's own
const taxiiPageSize = (limit: string | undefined): number => {
  let maxSize = MAX_TAXII_PAGINATION;
  if (limit) {
    const paramLimit = parseInt(limit, 10);
    maxSize = paramLimit > MAX_TAXII_PAGINATION ? MAX_TAXII_PAGINATION : paramLimit;
  }
  return maxSize;
};

export const collectionQuery = async (context: AuthContext, user: AuthUser, collection: BasicStoreEntity & Record<string, any>, args: Record<string, any>) => {
  const { added_after, limit, next, match = {} } = args;
  const { id, spec_version, type, version } = match;
  if (spec_version && spec_version !== '2.1') {
    throw FunctionalError('Invalid spec_version provided, only \'2.1\' supported', { spec_version });
  }
  if (version && version !== 'last') {
    throw FunctionalError('Invalid version provided, only \'last\' supported', { version });
  }
  const filters = collection.filters ? JSON.parse(collection.filters) : undefined;
  const options = await convertFiltersToQueryOptions(filters, {
    defaultTypes: [STIX_CORE_RELATIONSHIPS, STIX_SIGHTING_RELATIONSHIP, ABSTRACT_STIX_OBJECT],
    after: added_after,
    after_exclude: true,
  }) as PaginateOpts;
  // With SSTIX switched on "next" can carry a mark behind the platform's cursor; it is taken off here
  options.after = sstixTaxiiCursorAfter(next);
  options.bypassSizeLimit = true;
  options.first = taxiiPageSize(limit);
  if (type) options.types = type.split(',');
  if (id) options.ids = id.split(',');
  const currentIndex = collection.include_inferences ? READ_STIX_DATA_WITH_INFERRED : READ_STIX_INDICES;
  return elPaginate(context, user, currentIndex, options) as Promise<BasicConnection<BasicStoreBase>>;
};
// One page of a collection, with the first and the last of its selected objects. With SSTIX
// switched on the page also carries what its objects need (modules/sstix/sstix-taxii-page.ts):
// it can then hold added objects after the selected ones, and fewer selected objects than
// the query returned, so "more" and "next" follow the last selected object that is served.
// A collection the platform reads as an internal user (a public one without a user) keeps
// the platform's own page.
export const restCollectionStixPage = async (context: AuthContext, user: AuthUser, collection: BasicStoreEntity & Record<string, any>, args: Record<string, any>) => {
  const { edges, pageInfo } = await collectionQuery(context, user, collection, args);
  const edgeIds = edges.map((e: any) => e.node.internal_id);
  const plan = isFeatureEnabled(SSTIX_FEATURE_FLAG) ? sstixTaxiiPagePlan(user, collection) : undefined;
  const definitionsSent = sstixTaxiiCursorHasDefinitions(args.next);
  const page = plan?.compose
    ? await composeSstixTaxiiPage(context, user, edgeIds, {
        limit: taxiiPageSize(args.limit),
        additions: !args.match?.id && !args.match?.type,
        references: plan.references,
        definitions: !definitionsSent,
      })
    : undefined;
  const served = page ? page.served : edges.length;
  let instances: any[] = page ? page.objects : await stixLoadByIds(context, user, edgeIds);
  if (collection.score_to_confidence === true) {
    instances = instances.map((i: any) => {
      if (i.type === 'indicator') {
        const score = i.x_opencti_score ?? i.extensions[STIX_EXT_OCTI]?.score;
        if (isNotEmptyField(score)) {
          return { ...i, confidence: score };
        }
      }
      return i;
    });
  }
  return {
    envelope: {
      more: pageInfo.hasNextPage || served < edges.length,
      next: page ? sstixTaxiiCursorWithDefinitions(edges[served - 1]?.cursor || '', definitionsSent || page.definitionsSent) : edges[served - 1]?.cursor || '',
      objects: instances,
    },
    first: page ? page.first : R.head(instances),
    last: page ? page.last : R.last(instances),
  };
};
export const restCollectionStix = async (context: AuthContext, user: AuthUser, collection: BasicStoreEntity & Record<string, any>, args: Record<string, any>) => {
  return (await restCollectionStixPage(context, user, collection, args)).envelope;
};
export const restCollectionManifest = async (context: AuthContext, user: AuthUser, collection: BasicStoreEntity & Record<string, any>, args: Record<string, any>) => {
  const { edges, pageInfo } = await collectionQuery(context, user, collection, args);
  const objects = await Promise.all(edges.map((e: any) => prepareManifestElement(e.node)));
  return {
    more: pageInfo.hasNextPage,
    next: R.last(edges)?.cursor || '',
    objects,
  };
};
export const restBuildCollection = (collection: BasicStoreEntity & Record<string, any>) => {
  return {
    id: collection.id,
    title: collection.name,
    description: collection.description,
    can_read: collection.entity_type === ENTITY_TYPE_TAXII_COLLECTION,
    can_write: collection.entity_type === ENTITY_TYPE_INGESTION_TAXII_COLLECTION,
    media_types: [STIX_MEDIA_TYPE],
  };
};
export const restAllCollections = async (context: AuthContext, user: AuthUser) => {
  const collections = await fullEntitiesList(context, user, [ENTITY_TYPE_TAXII_COLLECTION, ENTITY_TYPE_INGESTION_TAXII_COLLECTION]);
  return collections
    .filter((c: BasicStoreEntity & Record<string, any>) => !(c.entity_type === ENTITY_TYPE_INGESTION_TAXII_COLLECTION && c.ingestion_running === false))
    .map((c: BasicStoreEntity & Record<string, any>) => restBuildCollection(c));
};
