import { conflict, notFound } from '../../core/errors.js';
import { getPrisma } from '../../db/prisma.js';
import { asJson } from '../../db/json.js';
import type { CreateConnectorInput, UpdateConnectorInput } from './campaign.schemas.js';

/**
 * Source connectors (FR-DD-02, FR-DD-03).
 *
 * Search runs through pluggable connectors rather than one platform, so the
 * product is never hostage to a single source. Two kinds coexist:
 *
 *   shared  (`company_id IS NULL`) — platform-level, readable and usable by
 *                                    every tenant, editable by none of them.
 *   private (`company_id = tenant`) — the tenant's own, fully theirs.
 *
 * BRD 7.4's source policy is the constraint behind this: "search everywhere"
 * means every source that is enabled, technically reachable, and permitted to
 * be used automatically — respecting each platform's API terms, rate limits and
 * access controls.
 */

const connectorSelect = {
  id: true,
  companyId: true,
  name: true,
  provider: true,
  status: true,
  config: true,
  lastErrorAt: true,
  lastErrorMessage: true,
  createdAt: true,
} as const;

/** Hides connector configuration from non-admins; it can name credentials. */
const present = (connector: {
  id: string;
  companyId: string | null;
  name: string;
  provider: string;
  status: string;
  config: unknown;
  lastErrorAt: Date | null;
  lastErrorMessage: string | null;
  createdAt: Date;
}) => ({
  id: connector.id,
  name: connector.name,
  provider: connector.provider,
  status: connector.status,
  /** Shared connectors cannot be edited by a tenant. */
  scope: connector.companyId === null ? ('shared' as const) : ('private' as const),
  config: connector.config,
  lastErrorAt: connector.lastErrorAt,
  lastErrorMessage: connector.lastErrorMessage,
  createdAt: connector.createdAt,
});

export async function listConnectors(companyId: string) {
  const connectors = await getPrisma().sourceConnector.findMany({
    where: { OR: [{ companyId }, { companyId: null }] },
    select: connectorSelect,
    orderBy: [{ companyId: 'asc' }, { name: 'asc' }],
  });

  return connectors.map(present);
}

/** Loads a connector the tenant owns. Shared ones are readable but not editable. */
async function loadEditable(companyId: string, connectorId: string) {
  const connector = await getPrisma().sourceConnector.findUnique({
    where: { id: connectorId },
    select: connectorSelect,
  });

  if (!connector || (connector.companyId !== companyId && connector.companyId !== null)) {
    throw notFound('Source connector not found', { messageAr: 'مصدر البحث غير موجود' });
  }

  if (connector.companyId === null) {
    throw conflict('This is a shared platform connector and cannot be modified by a tenant', {
      messageAr: 'هذا مصدر مشترك على مستوى المنصة ولا يمكن تعديله',
    });
  }

  return connector;
}

export async function createConnector(companyId: string, input: CreateConnectorInput) {
  const prisma = getPrisma();

  const duplicate = await prisma.sourceConnector.findFirst({
    where: { companyId, name: input.name },
    select: { id: true },
  });

  if (duplicate) {
    throw conflict('A connector with this name already exists', {
      messageAr: 'يوجد مصدر بنفس الاسم',
      details: [{ path: 'name', message: 'Name is already used' }],
    });
  }

  const connector = await prisma.sourceConnector.create({
    data: {
      companyId,
      name: input.name,
      provider: input.provider,
      config: asJson(input.config),
    },
    select: connectorSelect,
  });

  return present(connector);
}

export async function updateConnector(companyId: string, connectorId: string, input: UpdateConnectorInput) {
  await loadEditable(companyId, connectorId);

  const data: Record<string, unknown> = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.status !== undefined) data.status = input.status;
  if (input.config !== undefined) data.config = asJson(input.config);

  // Re-enabling a connector clears the failure that took it out of service.
  if (input.status === 'ACTIVE') {
    data.lastErrorAt = null;
    data.lastErrorMessage = null;
  }

  const connector = await getPrisma().sourceConnector.update({
    where: { id: connectorId },
    data,
    select: connectorSelect,
  });

  return present(connector);
}
