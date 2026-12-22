import type { ToolReference } from '../../models/tools/ToolReference.js';
import type { ToolSelectionCatalog } from '../../ports/services/tools/ToolSelectionCatalog.js';

/** Saved tools and child Runs cannot inherit a per-message opt-in. Preserve
 * dynamic names that aren't registered in the deployment's tool catalog. */
export function inheritedToolSelection(tools: ToolReference[], catalog?: ToolSelectionCatalog): ToolReference[] {
  if (!tools.length || !catalog) return tools;

  const all = catalog.names();
  const implicit = catalog.names('implicit');
  return tools.filter(({ name }) => !all.has(name.trim()) || implicit.has(name.trim()));
}
