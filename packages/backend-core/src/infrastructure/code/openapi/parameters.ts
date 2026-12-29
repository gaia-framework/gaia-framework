export const sessionId = { name: 'id', in: 'path', required: true, schema: { type: 'string' } } as const;
export const rejected = { $ref: '#/components/responses/CodeRequestRejected' };
export const unconfirmed = {
  description: 'Rejected or unconfirmed operation. Re-read the authorized state before retrying.',
};
