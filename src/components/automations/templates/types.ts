import type { FieldDef } from '../catalog';
import type { AutomationGraph } from '../../../types/automation';

/** A template parameter reuses the automation builder's field model. */
export type ParamSpec = FieldDef;

export interface BuiltAutomation {
  name: string;
  description: string;
  config: AutomationGraph;
}

export interface AutomationTemplate {
  id: string;
  name: string;
  description: string;
  icon: string;            // UiIcon name
  tags: string[];
  params: ParamSpec[];
  /** True when build() can install several automations. The wizard then seeds Name/Description
   * from this template (not the first built automation) and prefixes every installed name. */
  multi?: boolean;
  /** Param names that must be filled in. The wizard refuses to install while one is blank,
   * and the catalog integrity matrix skips blank values for them. */
  required?: string[];
  /** May return ONE automation or an ARRAY (a bridge template produces a pair). */
  build(values: Record<string, unknown>): BuiltAutomation | BuiltAutomation[];
}

/** True for a param value the wizard treats as not filled in. */
export function isBlankParam(v: unknown): boolean {
  if (Array.isArray(v)) return v.length === 0;
  return v == null || (typeof v === 'string' && v.trim() === '');
}
