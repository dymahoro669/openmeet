import fs from 'node:fs';
import { ServiceHost, validateServices, type ServicesConfig } from '@openmeet/kernel';
import { UtilityProcessTransport, defaultEntryScript } from './transport';

export interface ServicesRuntime {
  host: ServiceHost;
  transport: UtilityProcessTransport;
  config: ServicesConfig;
}

/**
 * Read `services.json` (WeMeet analogue: `resources/raw/services.config.json`
 * — docs 06 §1), validate it, and bring up the `run_type: "instant"` hosts.
 */
export async function startServices(
  configPath: string,
  log: (message: string, ...rest: unknown[]) => void,
): Promise<ServicesRuntime> {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
  } catch (e) {
    log('services config unreadable:', String(e));
    throw new Error(`services config unreadable: ${String(e)}`);
  }

  const validation = validateServices(raw);
  if (!validation.ok) {
    log('invalid services config:', JSON.stringify(validation.issues));
    throw new Error('invalid services config');
  }

  const transport = new UtilityProcessTransport({
    entryScript: defaultEntryScript(),
    log,
  });
  const host = new ServiceHost(validation.config, transport, { log });
  await host.start();

  log(
    `services up: ${validation.config
      .map((e) => `${e.host_name}[${e.services.join(',')}]`)
      .join(' ')}`,
  );
  return { host, transport, config: validation.config };
}
