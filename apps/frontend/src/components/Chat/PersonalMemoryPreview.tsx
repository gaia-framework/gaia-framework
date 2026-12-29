export default function PersonalMemoryPreview({ value }: Readonly<{ value: { content: string } | null }>) {
  if (!value) {
    return <p role="alert">The exact memory preview is unavailable. Reject this request and ask GAIA to prepare it again.</p>;
  }

  return (
    <section className="approval-message__arguments" aria-label="Personal memory to save">
      <dl>
        <dt>Save to</dt>
        <dd>Personal</dd>
        <dt>Memory</dt>
        <dd style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{value.content}</dd>
      </dl>
      <p>Available in your regular chats and Default projects. Project-only chats still cannot read Personal memories.</p>
    </section>
  );
}
