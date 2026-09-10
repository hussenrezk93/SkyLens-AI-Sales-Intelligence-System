import { env, isProduction } from '../../../config/env.js';
import { childLogger } from '../../../core/logger.js';
import { unprocessable } from '../../../core/errors.js';
import { SimulationDriver } from './simulation.js';
import type { SourceDriver } from './types.js';
import type { ConnectorProvider } from '../../../generated/prisma/enums.js';

/**
 * Maps a connector's provider to the driver that runs it.
 *
 * Registering a real driver is the whole extension point: implement
 * `SourceDriver`, add it to `REAL_DRIVERS`, and the pipeline uses it with no
 * other change. Until then every provider falls through to the simulation
 * driver, which is refused in production unless explicitly allowed.
 */

const log = childLogger('source-drivers');

/**
 * Real drivers, by provider. Empty by design: BRD section 16 leaves the choice
 * of connectors and their APIs to technical design, and guessing an API here
 * would be worse than leaving the seam visible.
 */
const REAL_DRIVERS = new Map<ConnectorProvider, () => SourceDriver>();

let warnedAboutSimulation = false;

/**
 * Resolves the driver for a provider.
 *
 * Throws rather than silently simulating when simulation is not permitted —
 * quietly returning fabricated businesses in production is the exact failure
 * BR-05 exists to prevent.
 */
export function driverFor(provider: ConnectorProvider): SourceDriver {
  const real = REAL_DRIVERS.get(provider);
  if (real) return real();

  if (isProduction && !env.ALLOW_SIMULATED_DISCOVERY) {
    throw unprocessable(
      `No real source driver is configured for ${provider}. Configure one, or set ` +
        'ALLOW_SIMULATED_DISCOVERY=true to accept clearly-labelled simulated results.',
      { messageAr: 'لا يوجد مصدر بحث حقيقي مهيأ لهذا النوع' },
    );
  }

  if (!warnedAboutSimulation) {
    warnedAboutSimulation = true;
    log.warn(
      'No real source drivers are registered. Discovery will return SIMULATED companies, ' +
        'labelled as such on every row. Do not treat them as real businesses.',
    );
  }

  return new SimulationDriver(provider);
}

/** True while nothing but simulated discovery is available. */
export const discoveryIsSimulated = (): boolean => REAL_DRIVERS.size === 0;
