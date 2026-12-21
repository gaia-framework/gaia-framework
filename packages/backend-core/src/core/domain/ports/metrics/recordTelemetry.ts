/** Diagnostic callbacks must never alter a committed decision, retry a side effect or mask an error. */
export function recordTelemetry(record: () => void): void {
  try {
    record();
  } catch {
    // A second attempt (including through a logger) could touch the same failing exporter.
  }
}
