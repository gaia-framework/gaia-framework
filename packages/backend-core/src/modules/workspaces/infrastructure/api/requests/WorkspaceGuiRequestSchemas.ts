import { z } from 'zod';

const positive = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const coordinate = z.number().int().min(0).max(65_535);
const point = z.strictObject({ x: coordinate, y: coordinate });
// Exact canonical decimal range 1..9007199254740991. Zod emits this regex; custom numeric refinements are runtime-only.
const generationQueryPattern = new RegExp('^(?:' + [
  '[1-9][0-9]{0,14}',
  '[1-8][0-9]{15}',
  '900[0-6][0-9]{12}',
  '90070[0-9]{11}',
  '90071[0-8][0-9]{10}',
  '900719[0-8][0-9]{9}',
  '9007199[01][0-9]{8}',
  '90071992[0-4][0-9]{7}',
  '900719925[0-3][0-9]{6}',
  '9007199254[0-6][0-9]{5}',
  '90071992547[0-3][0-9]{4}',
  '9007199254740[0-8][0-9]{2}',
  '90071992547409[0-8][0-9]',
  '900719925474099[01]',
].join('|') + String.raw`)(?![\s\S])`);
const buttonEdges = z.array(z.strictObject({ x: coordinate.max(1279), y: coordinate.max(799) })).max(16);
const viewShape = { viewId: z.uuid(), generation: positive, parentRunId: z.string().min(1).max(256) };
export const workspaceGuiViewSchema = z.strictObject(viewShape);
export const workspaceGuiViewQuerySchema = z.strictObject({ viewId: z.uuid(),
  generation: z.string().regex(generationQueryPattern), parentRunId: viewShape.parentRunId });
export const workspaceGuiControlRequestSchema = z.strictObject({ ...viewShape,
  expectedRevision: positive.nullable(), target: z.enum(['human', 'run']) });

const pathDrag = z.strictObject({ path: z.array(point).min(2).max(256) });
const interactiveDrag = pathDrag.extend({ interactive: z.literal(true) });
const orderedDrag = interactiveDrag.extend({ path: z.array(point).length(2), buttonEdges });
const dragPayload = z.union([interactiveDrag.partial({ interactive: true }), orderedDrag]).meta({
  override: ({ jsonSchema }) => {
    // Both alternatives require the same path. Keep that field visible to clients inspecting the enclosing payload.
    const pathOption = jsonSchema.anyOf?.[0];
    if (!pathOption || !('properties' in pathOption) || !pathOption.properties?.path) throw new Error('Missing GUI drag path schema');
    jsonSchema.type = 'object';
    jsonSchema.properties = { path: pathOption.properties.path };
    jsonSchema.required = ['path'];
  },
});

function inputActions<T extends z.ZodType>(drag: T) {
  return z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('gui_click'), payload: point.extend({ button: z.number().int().min(1).max(3) }) }),
    z.strictObject({ action: z.literal('gui_double_click'), payload: point }),
    z.strictObject({ action: z.literal('gui_move'), payload: point }),
    z.strictObject({ action: z.literal('gui_drag'), payload: drag }),
    z.strictObject({ action: z.literal('gui_scroll'), payload: point.extend({
      scroll_x: z.number().int().min(-100).max(100), scroll_y: z.number().int().min(-100).max(100) }) }),
    z.strictObject({ action: z.literal('gui_type'), payload: z.strictObject({ text: z.string().max(10_000) }) }),
    z.strictObject({ action: z.literal('gui_keypress'), payload: z.strictObject({ keys: z.array(z.string().min(1).max(64)).min(1).max(16) }) }),
  ]);
}
export const workspaceGuiInputActionSchema = inputActions(dragPayload);
export const workspaceGuiDragSampleSchema = z.strictObject({ ...viewShape, operationId: z.uuid(), epoch: positive,
  sequence: positive, x: coordinate.max(1279), y: coordinate.max(799), release: z.boolean(), buttonEdges: buttonEdges.optional() });
const operationShape = { ...viewShape, operationId: z.uuid(), input: workspaceGuiInputActionSchema };
export const workspaceGuiInputRequestSchema = z.strictObject({ ...operationShape, expectedRevision: positive });
const operationResult = z.strictObject({ ...operationShape, source: z.literal('operation'), epoch: positive });
const pendingResult = z.strictObject({ ...viewShape, source: z.literal('pending'), expectedRevision: positive });
const cancel = z.literal(true);
const operationOptions = operationResult.extend({ admissionRevision: positive.optional(), cancelIfUndelivered: cancel.optional() });
export const workspaceGuiResultRequestSchema = z.discriminatedUnion('source', [operationOptions,
  pendingResult.extend({ cancelIfUndelivered: cancel.optional() })]);

/** Keep the published recovery forms addressable as new options and interactive gestures are added.
 * Each request matches exactly one form; runtime dispatch still branches directly on its source. */
export const workspaceGuiResultContractSchema = z.xor([
  operationResult.extend({ input: inputActions(pathDrag) }),
  pendingResult,
  operationOptions.required({ admissionRevision: true }),
  operationResult.extend({ cancelIfUndelivered: cancel }),
  pendingResult.extend({ cancelIfUndelivered: cancel }),
  operationResult.extend({ input: z.strictObject({ action: z.literal('gui_drag'), payload: z.union([interactiveDrag, orderedDrag]) }) }),
]);
export const workspaceGuiScreenshotRequestSchema = z.strictObject({ ...viewShape, operationId: z.uuid() });
