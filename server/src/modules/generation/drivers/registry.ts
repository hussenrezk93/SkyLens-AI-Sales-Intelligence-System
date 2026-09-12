import { env, isTest } from '../../../config/env.js';
import { unprocessable } from '../../../core/errors.js';
import { GeminiSearchDriver } from './gemini-search.js';
import { QwenSearchDriver } from './qwen-search.js';
import { OsmPlacesDriver } from './osm-places.js';
import { SimulationDriver } from './simulation.js';
import type { SourceDriver } from './types.js';
import type { ConnectorProvider } from '../../../generated/prisma/enums.js';

/** The engine behind WEB_SEARCH - see DISCOVERY_PROVIDER. */
export const discoveryEngine = (): 'qwen' | 'gemini' => env.DISCOVERY_PROVIDER ?? (env.QWEN_API_KEY ? 'qwen' : 'gemini');

/** Live source drivers available to development and production. */
const REAL_DRIVERS = new Map<ConnectorProvider, () => SourceDriver>([
  ['WEB_SEARCH', () => (discoveryEngine() === 'qwen' ? new QwenSearchDriver() : new GeminiSearchDriver())],
  // Businesses that are on the map, alongside the ones a model recalls.
  ['MAPS_BUSINESS_DATABASE', () => new OsmPlacesDriver()],
]);

/**
 * Resolves a source driver. Simulation is a deterministic test fixture only;
 * a development or production run can never fall back to fabricated leads.
 */
export function driverFor(provider: ConnectorProvider): SourceDriver {
  if (isTest) return new SimulationDriver(provider);

  const real = REAL_DRIVERS.get(provider);
  if (real) return real();

  throw unprocessable(`No live source driver is configured for ${provider}.`, {
    messageAr: 'لا يوجد مصدر بحث حقيقي مهيأ لهذا النوع',
  });
}

/** True only in the test runtime, where unsupported connectors use fixtures. */
export const discoveryIsSimulated = (): boolean => isTest;
