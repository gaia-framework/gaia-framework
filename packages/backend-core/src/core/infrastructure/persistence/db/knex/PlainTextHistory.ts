/** Keep the v1 index predicate identical in migration and reads, including literal JSON paths. */
export function messageHistoryExceptionV1(postgres: boolean): string {
  // Missing fields, JSON null, malformed legacy rows and ambiguous sequence keys must fail closed.
  const plain = postgres
    ? `CASE WHEN jsonb_typeof("content") = 'array' THEN
        jsonb_array_length("content") = 1 AND "content"->0->>'type' = 'text'
        AND jsonb_typeof("content"->0->'text') = 'string'
      END`
    : `CASE WHEN json_valid("content") THEN
        json_array_length("content") = 1 AND json_extract("content", '$[0].type') = 'text'
        AND json_type("content", '$[0].text') = 'text'
      END`;
  return `("sequence" IS NULL OR "sequence" < 1 OR "sequence" > 9007199254740991 OR (${plain}) IS NOT TRUE)`;
}
