export default function AuthProgress({ label }: Readonly<{ label: string }>) {
  return (
    <main className="auth-progress">
      <img src={`${import.meta.env.BASE_URL}gaia-mark.svg`} width="48" height="48" alt="GAIA" />
      <output>{label}</output>
    </main>
  );
}
