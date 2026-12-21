import { createContext, useContext, useLayoutEffect, useState } from 'react';
import { A2uiSurface, createComponentImplementation } from '@a2ui/react';
import {
  Catalog,
  ChildListSchema,
  MessageProcessor,
  STRICT_VALIDATION,
  type AgentToRendererMessage,
} from '@a2ui/web_core/v1_0';
import { z } from 'zod';
import { ComposeBlock, LayoutBlock } from './ComposeBlocks';
import { containers, controls, kinds, type Block, type Composition } from './composition';

const version = '1.0';
const surfaceId = 'answer';
const EditContext = createContext<(id: string, value: string) => void>(() => {});
const componentName = (kind: string) => 'Gaia' + kind[0].toUpperCase() + kind.slice(1);

// The protocol also supports function calls. Our catalog only needs strings
// and locally generated bindings into the display model for this answer.
const boundText = z.union([
  z.string(),
  z.object({
    '@path': z.string().regex(/^\/blocks\/\d+\/(?:label|value|items\/\d+\/(?:label|value|detail))$/),
  }).strict(),
]);

const items = z.array(z.object({
  label: boundText,
  value: boundText,
  detail: boundText,
}).strict()).max(16);

const layoutSchema = z.object({
  value: boundText,
  label: boundText,
  children: ChildListSchema,
  titles: z.array(boundText).max(48),
  figuresOnly: z.boolean(),
  items,
}).strict();

const contentSchema = z.object({
  label: boundText,
  value: boundText,
  config: z.string(),
  search: boundText.optional(),
  storageKey: z.string(),
  inputKey: z.string(),
  items,
}).strict();

function layout(kind: string) {
  return createComponentImplementation({ name: componentName(kind), schema: layoutSchema }, ({ props, buildChild }) => {
    const children = Array.isArray(props.children) ? props.children.map((child, i) => {
      const id = typeof child === 'string' ? child : child.id;
      return { id, label: props.titles[i], content: buildChild(id) };
    }) : [];
    return (
      <LayoutBlock kind={kind} label={props.label} value={props.value}
        parts={children} items={props.items} figuresOnly={props.figuresOnly} />
    );
  });
}

function content(kind: Block['kind']) {
  return createComponentImplementation({ name: componentName(kind), schema: contentSchema }, function BoundContent({ props }) {
    const update = useContext(EditContext);
    return (
      <ComposeBlock {...props} kind={kind} change={next => update(props.inputKey, next)} />
    );
  });
}

const isLayout = (kind: string) => containers.some(container => container === kind);
const catalog = new Catalog('https://gaia-framework.org/catalogs/answers/v2', version, [
  layout('root'),
  ...kinds.map(kind => isLayout(kind) ? layout(kind) : content(kind)),
], []);

function components(nodes: Block[], invocation: string) {
  const hasInputs = nodes.some(node => controls.some(input => input === node.kind));
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  const childIds = (parent: string) => nodes.filter(node => node.parent === parent).map(node => index.get(node.id)!);
  const path = (i: number, key: string) => ({ '@path': '/blocks/' + i + '/' + key });
  const name = (i: number) => 'block_' + i;
  function group(id: string) {
    const indices = childIds(id);
    return {
      children: indices.map(name),
      titles: indices.map(i => path(i, 'label')),
      figuresOnly: indices.length > 0 && indices.every(i => ['metric', 'progress'].includes(nodes[i].kind)),
    };
  }
  return [
    { id: 'root', component: componentName('root'), label: '', value: '', items: [], ...group('') },
    ...nodes.map((node, i) => {
      const parent = nodes[index.get(node.parent) ?? -1];
      const singlePanel = parent?.kind === 'accordion' && !parent.value && childIds(parent.id).length === 1
        && (!parent.label || nodes[index.get(parent.parent) ?? -1]?.kind === 'tabs');
      const titled = parent?.kind === 'tabs' || (parent?.kind === 'accordion' && !singlePanel);
      const common = {
        id: name(i),
        component: componentName(node.kind),
        label: titled && (isLayout(node.kind) || node.kind === 'text' || node.kind === 'markdown') ? '' : path(i, 'label'),
        items: node.items.map((_, j) => ({
          label: path(i, 'items/' + j + '/label'),
          value: path(i, 'items/' + j + '/value'),
          detail: path(i, 'items/' + j + '/detail'),
        })),
      };
      if (isLayout(node.kind)) return { ...common, value: path(i, 'value'), ...group(node.id) };

      // An input named "filter" or ending in "_filter" immediately before
      // a sibling table binds to its search. Other tables own their controls.
      const prev = nodes[i - 1];
      const filter = node.kind === 'table' && prev?.kind === 'input'
        && prev.parent === node.parent && /(?:^|_)filter$/i.test(prev.id);
      const fixed = hasInputs && ['pie', 'line', 'bars'].includes(node.kind)
        && node.items.every(item => !item.value.includes('{'));
      return {
        ...common,
        value: path(i, 'value'),
        ...(filter && { search: path(i - 1, 'value') }),
        config: fixed ? 'fixed-chart' : node.kind === 'slider' || node.kind === 'button' ? node.value : '',
        storageKey: 'gaia:checklist:' + invocation + ':' + node.id,
        inputKey: node.id,
      };
    }),
  ];
}

// One isolated processor per invocation. Replaying a snapshot only updates
// the data model. Subsequent sections append without rebuilding the surface.
function createProcessor() {
  const processor = new MessageProcessor([catalog], undefined, {
    version,
    validationConfig: {
      ...STRICT_VALIDATION,
      targetVersion: version,
      allowedMessages: ['createSurface', 'updateComponents', 'updateDataModel'],
    },
  });
  const errors = processor.processMessagesWithErrors([
    { version, createSurface: { surfaceId, catalogId: catalog.id } },
  ]);
  const surface = processor.getSurface(surfaceId);
  if (errors.length || !surface) {
    processor.dispose();
    throw new Error('Unable to open the answer.');
  }

  let previous = '';
  function update(answer: Composition, blocks: Block[], invocation: string) {
    const structure = JSON.stringify(answer.nodes);
    const messages: AgentToRendererMessage[] = [
      { version, updateDataModel: { surfaceId, path: '/blocks', value: blocks } },
    ];
    if (previous !== structure) {
      messages.push({ version, updateComponents: { surfaceId, components: components(answer.nodes, invocation) } });
    }
    if (processor.processMessagesWithErrors(messages).length) throw new Error('Unable to display the answer.');
    previous = structure;
  }

  return { surface, update, dispose: () => processor.dispose() };
}

type Props = Readonly<{
  answer: Composition;
  blocks: Block[];
  invocation: string;
  onChange: (id: string, value: string) => void;
}>;

export default function CompositionSurface({ answer, blocks, invocation, onChange }: Props) {
  const [current, setCurrent] = useState<ReturnType<typeof createProcessor>>();
  useLayoutEffect(() => {
    const next = createProcessor();
    setCurrent(next);
    return () => next.dispose();
  }, [invocation]);

  useLayoutEffect(() => {
    current?.update(answer, blocks, invocation);
  }, [current, answer, blocks, invocation]);

  return current ? (
    <EditContext.Provider value={onChange}>
      <A2uiSurface surface={current.surface} />
    </EditContext.Provider>
  ) : null;
}
