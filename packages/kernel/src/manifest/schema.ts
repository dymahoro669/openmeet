import { z } from 'zod';

/**
 * Module manifest contract.
 *
 * Schema shape mirrors WeMeet's 52 real manifests (see rebuild/docs/
 * 03-module-system.md §2), expressed in our own vocabulary — no Tencent
 * content is copied, only the contract shape.
 */

export const PlatformSchema = z.enum([
  'desktop',
  'mobile',
  'android',
  'ios',
  'linux',
  'win',
  'macos',
]);

export const SchemeEntrySchema = z.object({
  /** e.g. "openmeet://page/settings" */
  name: z.string().min(1),
  /** Cross-module/cross-process callable. Default false. */
  exported: z.boolean().optional(),
  platform: z.array(PlatformSchema).optional(),
});

export const ContributeItemSchema = z.object({
  /** e.g. "ai_summary:extension:inmeeting.topbar.status" */
  extension: z.string().min(1),
  platform: z.array(PlatformSchema).optional(),
  /** Synonym of `platform`, kept for contract parity. */
  support: z.array(PlatformSchema).optional(),
});

export const ActivationEventSchema = z.union([
  z.string().min(1),
  z.object({
    event: z.string().min(1),
    platform: z.array(PlatformSchema).optional(),
  }),
]);

export const ExcludeBuildSchema = z.object({
  channel: z.array(z.string()).optional(),
  platform: z.array(z.string()).optional(),
});

export const AppModelEventSchema = z.object({
  model_type: z.number().int(),
  event_id: z.array(z.number().int()),
});

export const ModuleManifestSchema = z.strictObject({
  name: z.string().min(1),
  /** Resource directory key, e.g. "settings_module". */
  path: z.string().regex(/^[a-z0-9_]+_module$/, 'path must be <name>_module'),
  version: z.string(),
  group: z.string().min(1),
  description: z.string().optional(),
  dependencies: z
    .strictObject({ runtime: z.string().optional() })
    .optional(),
  schemes: z.array(SchemeEntrySchema),
  /** Extension point id → contributions. */
  contributes: z.record(z.string(), z.array(ContributeItemSchema)).optional(),
  /** Extension points this module declares ownership of. */
  contributesid: z.array(z.string()).optional(),
  activation_events: z.array(ActivationEventSchema).optional(),
  activation_app_model_events: z.array(AppModelEventSchema).optional(),
  exclude_build: z.array(ExcludeBuildSchema).optional(),
  commands: z.array(z.string()).optional(),
  auto_load: z.number().int().optional(),
});

export type Platform = z.infer<typeof PlatformSchema>;
export type SchemeEntry = z.infer<typeof SchemeEntrySchema>;
export type ContributeItem = z.infer<typeof ContributeItemSchema>;
export type ExcludeBuild = z.infer<typeof ExcludeBuildSchema>;
export type ModuleManifest = z.infer<typeof ModuleManifestSchema>;

export interface ManifestIssue {
  path: string;
  message: string;
}

export type ManifestValidation =
  | { ok: true; manifest: ModuleManifest }
  | { ok: false; issues: ManifestIssue[] };

export function validateManifest(input: unknown): ManifestValidation {
  const result = ModuleManifestSchema.safeParse(input);
  if (result.success) return { ok: true, manifest: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((i) => ({
      path: i.path.join('.'),
      message: i.message,
    })),
  };
}
