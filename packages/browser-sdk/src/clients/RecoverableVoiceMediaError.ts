/** A transient RTC join failure. Authorization, permissions and invalid grants remain terminal. */
export class RecoverableVoiceMediaError extends Error {
  override readonly name = 'RecoverableVoiceMediaError';
}
