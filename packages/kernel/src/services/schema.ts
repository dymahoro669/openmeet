import { z } from 'zod';

/**
 * Service-host configuration — same contract shape as WeMeet's
 * `resources/raw/services.config.json` (docs 06 §1):
 * which module declares a service and which host process runs it.
 */
export const RunTypeSchema = z.enum(['instant', 'lazy']);
export const ServiceEntrySchema = z.strictObject({
  /** Module that declares the service. */
  module_name: z.string().min(1),
  /** Process/host that runs it: "app" (in-process) or a utility host name. */
  host_name: z.string().min(1),
  run_type: RunTypeSchema,
  services: z.array(z.string().min(1)).min(1),
});
export const ServicesConfigSchema = z.array(ServiceEntrySchema);

export type RunType = z.infer<typeof RunTypeSchema>;
export type ServiceEntry = z.infer<typeof ServiceEntrySchema>;
export type ServicesConfig = z.infer<typeof ServicesConfigSchema>;

export interface ServiceIssue {
  path: string;
  message: string;
}

export type ServicesValidation =
  | { ok: true; config: ServicesConfig }
  | { ok: false; issues: ServiceIssue[] };

export function validateServices(input: unknown): ServicesValidation {
  const result = ServicesConfigSchema.safeParse(input);
  if (result.success) return { ok: true, config: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((i) => ({
      path: i.path.join('.'),
      message: i.message,
    })),
  };
}
