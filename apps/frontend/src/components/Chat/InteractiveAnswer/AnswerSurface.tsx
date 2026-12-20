import { Fragment, useEffect, useState } from 'react';
import { A2uiSurface, createComponentImplementation } from '@a2ui/react';
import { Catalog, ChildListSchema, MessageProcessor, STRICT_VALIDATION } from '@a2ui/web_core/v1_0';
import { z } from 'zod';
import { Bars, Checklist, Comparison, Quiz } from './AnswerSections';
import { sectionProps, type Answer } from './answerSchema';

const version = '1.0';
const surfaceId = 'answer';

const root = createComponentImplementation({
  name: 'Answer',
  schema: z.object({ children: ChildListSchema }).strict(),
}, ({ props, buildChild }) => (
  <>
    {Array.isArray(props.children) && props.children.map(child => {
      const id = typeof child === 'string' ? child : child.id;
      return <Fragment key={id}>{buildChild(id)}</Fragment>;
    })}
  </>
));

const catalog = new Catalog('https://gaia-framework.org/catalogs/answers/v1', version, [
  root,
  createComponentImplementation({
    name: 'Checklist',
    schema: sectionProps.extend({ storageKey: z.string() }),
  }, ({ props }) => <Checklist {...props} />),
  createComponentImplementation({ name: 'Bars', schema: sectionProps }, ({ props }) => <Bars {...props} />),
  createComponentImplementation({ name: 'Comparison', schema: sectionProps }, ({ props }) => <Comparison {...props} />),
  createComponentImplementation({ name: 'Quiz', schema: sectionProps }, ({ props }) => <Quiz {...props} />),
], []);

const components = { checklist: 'Checklist', comparison: 'Comparison', bars: 'Bars', quiz: 'Quiz' };

// Build the entire tree locally. Neither component IDs nor processor operations
// are taken from tool arguments. No functions or outbound actions are installed.
function createAnswerSurface(answer: Answer, invocation: string) {
  const processor = new MessageProcessor([catalog], undefined, {
    version,
    validationConfig: {
      ...STRICT_VALIDATION,
      targetVersion: version,
      allowedMessages: ['createSurface', 'updateComponents'],
    },
  });

  const sections = answer.sections.map(({ kind, heading, items }, index) => ({
    id: 'section_' + index,
    component: components[kind],
    heading,
    items,
    ...(kind === 'checklist' && { storageKey: `gaia:checklist:${invocation}:${index}` }),
  }));

  const errors = processor.processMessagesWithErrors([
    { version, createSurface: { surfaceId, catalogId: catalog.id } },
    {
      version,
      updateComponents: {
        surfaceId,
        components: [
          { id: 'root', component: 'Answer', children: sections.map(s => s.id) },
          ...sections,
        ],
      },
    },
  ]);

  const surface = processor.getSurface(surfaceId);
  if (errors.length || !surface) {
    processor.dispose();
    throw new Error('Unable to prepare the interactive answer.');
  }
  return { surface, dispose: () => processor.dispose() };
}

export default function AnswerSurface({ answer, invocation }: Readonly<{ answer: Answer; invocation: string }>) {
  // Live events, hydration and the final snapshot can supply different objects
  // with identical data. Keep the same surface and local state across them.
  const serialized = JSON.stringify(answer);
  const [current, setCurrent] = useState<ReturnType<typeof createAnswerSurface>>();

  useEffect(() => {
    const next = createAnswerSurface(JSON.parse(serialized), invocation);
    setCurrent(next);
    return () => next.dispose();
  }, [serialized, invocation]);

  return current ? <A2uiSurface surface={current.surface} /> : null;
}
