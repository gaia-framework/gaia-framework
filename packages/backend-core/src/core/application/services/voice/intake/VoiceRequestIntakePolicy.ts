import type { VoiceDelegationRecord, VoiceTranscriptEntry } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceTaskIntent } from '../review/VoiceTaskIntentResolver.js';
import { VoiceIntentValidationError } from '../../../../domain/errors/VoiceIntentValidationError.js';

export const spokenRequestGuidance = 'A transcript can drop connecting words, verbs and punctuation. '
  + 'For a read-only lookup, a polite question opening followed by a specific fact and its target is a complete request. '
  + 'For example, “Hi, could the opening hours for the Oak Street branch” asks for that branch’s hours. '
  + 'Distinguish a request from a mere mention, quotation or hypothetical. Never infer consent, a change to saved state or missing arguments.';

export const dependentRequestInstructions = 'Treat dependent steps toward one requested outcome as one request, not separate tasks. If a later step needs the result of an earlier step, include both in one resolvedInstruction and consume their full contiguous span. For example, discovering a device and acting on that discovered device is one request. Leave genuinely independent requests unconsumed for ordered review. This does not merge different task targets, approval decisions, or corrections; their existing rules remain unchanged.';

export const conversationalIntakeInstructions = `Conversational delegation intake:
reviewScope is supplied by the application. delegated_request permits new work from this provider handoff or explicit typed submission. existing_work reviews only interpret changes, consent, answers, cancellation or status for existing work; they cannot start new work, including follow-ups to completed Runs. addressed_answer is restricted to its supplied target.
Use the captured conversation, including assistant questions and user answers, to interpret a handoff. If an earlier instruction is unavailable or ambiguous, request a focused clarification or repetition rather than guessing a suffix-only instruction. Classify interpretation as conversation, insufficient_evidence or identified_request. Identified requests require a concrete requestGoal supported by user evidence.
For a complete identified request, return new and its complete resolvedInstruction. For an identified request missing a material detail, return clarify with one focused question. Reuse questionMessageId if the live assistant already asked that question. The application ends this intake attempt without dispatch; it does not create a dormant request or automatically review later captions to complete it. A fresh delegation or typed submission can use the ordinary conversation history to understand the answer. A completed Run is finished; status inquiries never start follow-ups. A fresh handoff answering a completed Run's question may use new with followUpTaskId and the complete authorized instruction.
Narration, thinking aloud and vague placeholders without a concrete requested goal use none and conversation. If evidence genuinely cannot yet establish whether a request exists, use pending and insufficient_evidence. This ends intake without starting work. GAIA may ask the caller to repeat a fresh spoken request. For new intake, none/conversation and pending/insufficient_evidence cannot become clarify: a clarification requires identified_request and a concrete requestGoal. This replaces the generic instruction to clarify missing intent when no request has been identified. Consume the reviewed portion; preserve any independent request later in the captured input. No new task is established by uncertainty alone.
Include supportingEvidenceIds according to supportingEvidenceRule, including the current evidence ID. Replaced evidence cannot authorize work. Copy consumedText verbatim only from currentInput; resolvedInstruction expresses the complete accumulated meaning. Return one ordered proposal; consume preceding ordinary conversation together with its first request, leaving subsequent independent instructions for the next review. Repeated delivery about already handled message/evidence uses continue/none. A distinct current user message requesting the operation is fresh evidence, even when its wording matches a completed request. In delegated_request scope, use new when that message asks to perform the operation; do not require the word "again". Compare coordination.currentMessageId with each task.inputMessageId to distinguish a new submission from already handled input. Asking about the existing result or confirming its parameters uses continue, not new. Existing uncertain operations still require reconciliation before another action.
Existing accepted task corrections, cancellation, approval decisions and clarification holds retain their existing rules. A pending possible change to actual work remains pending; clarification cannot grant approval. For approve/reject use coordination.currentDecisionInput as the entire present canonical user message and copy its trimmed text into confirmation. This can include reviewed spans of this same message, never consent from a previous user turn; do not copy only the unconsumed suffix. Bind consent to the exact current approval and arguments. Historical addressed request answers retain their target and authorization restrictions.`;

export function finishesUnacceptedIntake(record: VoiceDelegationRecord, intent: VoiceTaskIntent): boolean {
  return (record.reviewScope === 'delegated_request')
    && !record.clarificationTarget && !record.requestAnswerTarget && !intent.requestTarget && !intent.taskId
    && !intent.candidateTaskIds?.length && ['none', 'pending', 'clarify'].includes(intent.action);
}

export function validateIntakeProposal(
  intent: VoiceTaskIntent,
  scope: VoiceDelegationRecord['reviewScope'],
  entries: readonly VoiceTranscriptEntry[]
): void {
  if (scope === 'existing_work' && intent.action === 'new')
    throw new VoiceIntentValidationError('Control review cannot start new work or a completed task follow-up');
  if (scope === 'existing_work' && (intent.action === 'new' && !intent.requestTarget && !intent.followUpTaskId
    || ['clarify', 'pending'].includes(intent.action) && !intent.requestTarget && !intent.taskId
    && !intent.candidateTaskIds?.length
    && intent.interpretation === 'identified_request'))
    throw new VoiceIntentValidationError('Control review cannot admit unrelated work');
  if (!intent.requestTarget && !intent.taskId && !intent.candidateTaskIds?.length
    && ['new', 'clarify'].includes(intent.action)
    && (intent.interpretation !== 'identified_request' || !intent.requestGoal?.trim()))
    throw new VoiceIntentValidationError('An identified request goal is required');
  if (intent.questionMessageId && (intent.action !== 'clarify'
    || !entries.some(entry => entry.messageId === intent.questionMessageId && entry.speaker === 'assistant')))
    throw new VoiceIntentValidationError('Invalid clarification question source');
}

export function retainsTentativeEvidence(intent: VoiceTaskIntent): boolean {
  return intent.action === 'pending' && !intent.requestTarget && !intent.taskId && !intent.candidateTaskIds?.length;
}
