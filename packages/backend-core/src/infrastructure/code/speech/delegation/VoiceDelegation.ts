import { randomInt } from 'node:crypto';
import { CodeError, field, requireCode, type Task } from '../../../../modules/code/domain/Session.js';
import { sessionPermissions } from '../../runs/CodeApproval.js';
import type { CodeHost } from '../../CodeHost.js';
import {
  questionCommand,
  VoiceQuestions,
  type OptionCommand,
  type QuestionCommand,
} from './VoiceQuestions.js';

type Instruction = 'task' | 'steer' | 'answer' | 'status' | 'approve' | 'reject' | 'confirm' | 'cancel';
type Command =
  QuestionCommand | OptionCommand | { [K in Instruction]: { kind: K; value: string } }[Instruction];
type AnswerCommand = Exclude<Command, { kind: 'task' | 'steer' | 'status' | 'approve' | 'reject' }>;
type Verify = () => Promise<void>;
type Pending = { id: string; phrase: string; expires: number };

export function isAnswerPrefix(text: string) {
  return /^(?:gaia[\s,]+)?code[\s,.:?-]+answer[\s,:.!?-]*$/i.test(text.trim());
}

// A dropped wake word can prompt a read-back, never a submission.
export function clippedSubmit(text: string) {
  return /^submit[\s,.]+answers[.!]?$/i.test(text.trim());
}

export function unclearNavigation(text: string) {
  return /^(?:[a-z]+[\s,.]+)?(?:skip|next|previous)[\s,.]+question[.!]?$/i.test(text.trim());
}

// Only finalized user speech (or explicit typed input) can issue commands.
// Never let a provider's tool request, assistant reply or repository text act as consent.
export function voiceCommand(text: string): Command | undefined {
  const input = text.trim();
  const group = questionCommand(input);
  if (group) return group;
  const confirmation = /^(confirm|cancel)[\s,.]+instruction[.!]?$/i.exec(input);
  if (confirmation)
    return { kind: confirmation[1].toLowerCase() === 'confirm' ? 'confirm' : 'cancel', value: '' };
  // Some providers insert a sentence break after "Code". Accept it only
  // for answers. Keep leading minus signs and dotfiles in the reply.
  // A pause can split the separator into its own caption ("Code answer , Brief").
  // Only normalize the delimiter at the answer boundary, never the answer itself.
  const normalized = input
    .replace(/^(?:gaia[\s,]+)?code[.?]\s+(?=answer\b)/i, 'Code ')
    .replace(/^((?:gaia[\s,]+)?code[\s,:-]+answer)\s+[,:]\s+/i, '$1 ');
  const command = /^(?:gaia[\s,]+)?code[\s,:-]+(task|answer|steer)[\s,:.-](.+)$/is.exec(normalized);
  if (command && /[^\s,:.!?-]/.test(command[2]))
    return { kind: command[1].toLowerCase() as 'task' | 'answer' | 'steer', value: command[2].trim() };
  if (
    /^(?:gaia[\s,]+)?code[\s,:-]+status[?.! ]*$/i.test(input) ||
    /^what(?:'s| is) (?:the |my )?(?:task status|latest progress|test results?)[?.! ]*$/i.test(input) ||
    /^what files (?:have )?changed[?.! ]*$/i.test(input)
  ) return { kind: 'status', value: '' };
  // Transcription can put a sentence break after any spoken word. Preserve
  // the exact verb and both challenge words, including their order.
  const decision = /^(?:I\s+)?(approve|reject)[.,:]?\s+([a-z]+)[.,:]?\s+([a-z]+)[.!]?$/i.exec(input);
  if (decision)
    return {
      kind: decision[1].toLowerCase() === 'reject' ? 'reject' : 'approve',
      value: decision.slice(2).join(' ').toLowerCase(),
    };
}

// An uncertain recognition can prompt a retry, never dispatch an action.
export function unclearDecision(text: string) {
  return (
    /^(?:approved?|reject(?:ed)?)[\s,.:]+[a-z]+(?:[\s,.:]+[a-z]+)?[.!?]?$/i.test(text.trim().replace(/^I\s+/i, '')) &&
    !voiceCommand(text)
  );
}

// A fragmented confirmation is a request to clarify, never consent.
export function unclearConfirmation(text: string) {
  return (
    /^(?:confirm|cancel)(?:[\s,.?!]+(?:[a-z]+[\s,.?!]+){0,2}instructions?)?[.!?]?$/i.test(text.trim()) &&
    !voiceCommand(text)
  );
}

export function needsVoiceRetry(text: string) {
  const input = text.trim().replace(/^gaia[\s,]+/i, '');
  return (
    unclearDecision(input) ||
    isAnswerPrefix(input) ||
    /^code[,.!?\s:]*$/i.test(input) ||
    clippedSubmit(input) ||
    unclearNavigation(input) ||
    /^(?:cod[\s,:-]*|code)(?:task|answer|steer|status)\b/i.test(input) ||
    /^code[\s,:-]+ask\b/i.test(input) ||
    /^code(?:[\s,:-]+(?:task|answer|steer)|[.?]\s+answer)[\s,.!?]*$/i.test(input)
  );
}

// Prefer distinct, multi-syllable nouns. Common compounds such as “bluebird”
// frequently arrive as one word. We never guess a missing word from context.
const colors = ['blue', 'red', 'green', 'gold', 'purple', 'silver', 'white', 'yellow', 'orange', 'pink'];
const nouns = [
  'piano',
  'ladder',
  'pencil',
  'basket',
  'window',
  'candle',
  'bottle',
  'button',
  'camera',
  'suitcase',
  'tiger',
  'turtle',
  'rabbit',
  'dolphin',
  'helmet',
  'wagon',
];
const challenges = colors.flatMap((color) => nouns.map((noun) => color + ' ' + noun));

function decisionHint(phrase: string) {
  return 'Say “I approve ' + phrase + '” or “I reject ' + phrase + '”, or review on screen.';
}

// Use a short spoken label only when it covers the complete projected
// operation. Keep additional arguments visible for more complex requests.
function describeDecision(tool: NonNullable<Task['approval']>['tools'][number]) {
  if (tool.name === 'code_workspace' && tool.detail) {
    const read = /^action: "read"\npath: "([\w .@/-]{1,160})"$/.exec(tool.detail);
    if (read) return 'May I read ' + read[1] + '?';
    if (tool.detail === 'action: "list"') return 'May I list the workspace files?';
    if (tool.detail === 'action: "report"') return 'May I record the task report?';
    if (tool.detail === 'action: "check"') return 'May I run the configured checks?';
  }

  const label = tool.name === 'code_workspace' ? 'workspace action' : tool.name.replaceAll('_', ' ');
  return 'Review this ' + label + '. ' + (tool.detail || tool.summary).slice(0, 320) + '.';
}

export function voiceStatus(task: Task) {
  const review = task.review;
  const state = task.state === 'review' ? 'Ready for review.' : 'Task is ' + task.state + '.';
  const lines = [state, task.message.slice(0, 320).trim()].filter(Boolean);
  if (review) {
    const files = review.files.slice(0, 8).map((file) => file.path.slice(0, 100));
    const count = review.files.length;
    const fileLabel = count === 1 ? 'file' : 'files';
    lines.push(
      count
        ? `Last saved review: ${count} changed ${fileLabel}. ${files.join(', ')}.`
        : 'No changed files in the last saved review.',
    );
    const failures = review.checks.filter((check) => check.status === 'failed').length;
    const checkLabel = review.checks.length === 1 ? ' check, ' : ' checks, ';
    lines.push(review.checks.length ? review.checks.length + checkLabel + failures + ' failed.' : 'No saved checks.');
  }
  if (task.queuedPrompt) lines.push('One follow-up is queued.');
  return lines.join(' ');
}

export function voiceTarget(host: CodeHost, owner: string, raw: Record<string, unknown>) {
  requireCode(raw.accessMode !== 'full', 'Start full access from a paired text session.', 403);
  const targetId = field(raw.targetId, 128);
  const grant = host.grant(owner, targetId);
  const model = field(raw.model, 160);
  requireCode(host.models().includes(model), 'Select a coding model.', 400);
  const permissions = sessionPermissions(raw.permissions);
  if (grant.local)
    requireCode(
      typeof raw.expectedBase === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(raw.expectedBase),
      'Review the local checkout first.',
      409,
    );
  return {
    targetId,
    model,
    permissions,
    expectedBase: grant.local ? raw.expectedBase : undefined,
    accessMode: raw.accessMode,
    baseBranch: raw.baseBranch,
    additionalTargetIds: raw.additionalTargetIds,
    branchName: raw.branchName === undefined ? undefined : field(raw.branchName, 128),
    reasoningEffort: raw.reasoningEffort ?? undefined,
    delegation: raw.delegation,
    agentEdits: raw.agentEdits,
    agentWorkspace: raw.agentWorkspace,
    projectId: raw.projectId != null ? field(raw.projectId, 80) : undefined,
  };
}

export class VoiceDelegation {
  private pending?: Pending;
  private proposed?: {
    instruction: Command;
    groupOnly?: boolean;
    cursor: number;
    expires: number;
    question?: string;
    attempt?: string;
    permissions?: string;
  };
  private questionId?: string;
  private guidanceId?: string;
  private readonly questions = new VoiceQuestions();
  private missingAnswer?: { cursor: number; expires: number };
  private state?: string;
  private progress?: string;
  private lastUpdate = 0;
  private readonly remainingPhrases = [...challenges];
  private readonly scope?: string[];

  constructor(
    private readonly host: CodeHost,
    private readonly owner: string,
    public task: string | undefined,
    private readonly target?: ReturnType<typeof voiceTarget>,
    private readonly confirmInput = false,
  ) {
    if (target?.permissions?.autoApprove) this.scope = host.sessionTools(host.grant(owner, target.targetId));
  }

  questionCursor() {
    return this.questions.cursor;
  }

  get hasQuestion() {
    return !!this.questionId;
  }

  matchesOption(text: string) {
    return !!this.questions.matchChoice(text);
  }

  confirmationHint(text: string) {
    const offer = this.proposed;
    if (
      !offer ||
      offer.expires <= Date.now() ||
      offer.cursor !== this.questionCursor() ||
      this.pending ||
      !unclearConfirmation(text)
    )
      return;
    return 'Nothing confirmed. Say “confirm instruction” or “cancel instruction” as one phrase.';
  }

  // A long pause can produce two separate captions. A bare "answer" is
  // never a command. A different option cannot replace a pending read-back.
  choiceRecovery(text: string) {
    if (this.pending || !this.questions.hasOptions) return;
    const offer = this.proposed;
    if (!offer || offer.expires <= Date.now()) {
      if (/^answer[.,:]?$/i.test(text.trim())) return 'prefix';
      return;
    }
    if (offer.instruction.kind !== 'answer' || offer.cursor !== this.questionCursor()) return;
    const heard = this.questions.matchChoice(text);
    const previous = this.questions.matchChoice(offer.instruction.value);
    if (heard && previous && heard !== previous) return 'conflict';
  }

  // A clipped command is never enough to infer an answer. Offer a short
  // recovery window for one exact option on this question only.
  missingReply(text: string, cursor: number) {
    if (
      cursor !== this.questionCursor() ||
      !this.questions.draftNumber ||
      this.pending ||
      !isAnswerPrefix(text)
    )
      return;

    this.proposed = undefined;
    this.missingAnswer = undefined;
    if (!this.questions.hasOptions)
      return 'I missed the reply. Say Answer followed by your reply, or type it.';

    this.missingAnswer = { cursor, expires: Date.now() + 30_000 };
    return 'I missed the reply. Say the option name, Code option and its number, or type your answer.';
  }

  // A transcript that lost the wake word is never a command. During an
  // unanswered group item we can offer a read-back instead of guessing.
  suggestedDraft(text: string) {
    if (
      !this.questions.draftNumber ||
      this.pending ||
      (this.proposed && this.proposed.expires > Date.now())
    ) {
      return;
    }

    if (this.missingAnswer?.cursor === this.questionCursor() && this.missingAnswer.expires > Date.now()) {
      const choice = this.questions.matchChoice(text);
      if (choice) return choice;
    }

    const reply = /^answer[\s,:.-](.+)$/is.exec(text.trim())?.[1].trim();
    if (!reply || reply.length > 600 || !/[^\s,:.!?-]/.test(reply) || reply.endsWith('?')) return;
    return reply;
  }

  private proposeGroupAction(instruction: Command, cursor: number) {
    this.missingAnswer = undefined;
    this.proposed = undefined;
    const row = this.task && this.host.read(this.owner, this.task);
    if (
      this.pending ||
      !row ||
      row.approval ||
      cursor !== this.questionCursor() ||
      !row.question?.items?.length ||
      row.question.id !== this.questionId
    ) {
      return false;
    }
    if (instruction.kind === 'submit' && !row.question.items.every((item) => item.skipped || item.draft))
      return false;

    this.proposed = {
      instruction,
      cursor,
      question: row.question.id,
      attempt: row.attempt,
      permissions: JSON.stringify(row.permissions),
      expires: Date.now() + 90_000,
      groupOnly: true,
    };
    return true;
  }

  offerDraft(text: string, cursor: number, delayed = false) {
    const recovery = !delayed && this.choiceRecovery(text);
    if (recovery && cursor === this.questionCursor()) {
      this.proposed = undefined;
      this.missingAnswer = { cursor, expires: Date.now() + 30_000 };
      return recovery === 'conflict'
        ? 'No draft saved. I heard two different choices. Say just the option name or choose on screen.'
        : 'I missed the reply. Say just the option name, or type your answer on screen.';
    }

    let value = this.suggestedDraft(text);
    if (delayed) {
      const command = voiceCommand(text);
      value = command?.kind === 'answer' && !voiceCommand(command.value) ? command.value : undefined;
    }
    if (
      !value ||
      value.length > 600 ||
      !this.questions.draftNumber ||
      !this.proposeGroupAction({ kind: 'answer', value }, cursor)
    ) {
      this.proposed = undefined;
      this.missingAnswer = undefined;
      return 'No draft saved. Check the current question on screen.';
    }

    return (
      `For question ${this.questions.draftNumber}, I heard “${value}” ` +
      'Say confirm instruction to save this draft or cancel instruction to discard it.'
    );
  }

  offerSubmission(cursor: number) {
    if (!this.proposeGroupAction({ kind: 'submit', value: '' }, cursor)) {
      return 'Nothing sent. Check the current questions on screen.';
    }
    return 'Check what I heard. “Submit all voice answers” Say confirm instruction to send them or cancel instruction to discard the request.';
  }

  private eligible(row: Task) {
    const tools = this.host.sessionTools(this.host.grant(this.owner, row.targetId));
    return row.approval?.tools.length === 1 && tools.includes(row.approval.tools[0].name);
  }

  private takePhrase() {
    // A delayed caption from this call must never match a later request.
    if (!this.remainingPhrases.length) return '';
    const index = randomInt(this.remainingPhrases.length);
    const phrase = this.remainingPhrases[index];
    this.remainingPhrases[index] = this.remainingPhrases.at(-1)!;
    this.remainingPhrases.pop();
    return phrase;
  }

  decisionRetry(row: Task) {
    const pending = this.pending;
    if (
      pending?.phrase &&
      row.approval?.id === pending.id &&
      pending.expires > Date.now() &&
      this.eligible(row)
    ) {
      return 'No decision was made. Pause between the two words. ' + decisionHint(pending.phrase);
    }
    return 'No decision was made. Check the current request on screen.';
  }

  observe(row: Task) {
    const notices: string[] = [];
    this.observeSteering(row, notices);
    this.observeApproval(row, notices);

    const notice = this.questions.observe(row.question);
    if (notice) notices.push(notice);
    this.questionId = row.question?.id;
    if (this.state && this.state !== row.state && row.state !== 'running') notices.push(voiceStatus(row));
    this.state = row.state;
    const recent = row.history
      .at(-1)
      ?.activity?.entries.slice()
      .reverse()
      .find((item) => item.kind === 'progress' && !item.text.startsWith('Auto-approved'));
    if (
      recent &&
      recent.at !== this.progress &&
      row.state === 'running' &&
      !row.approval &&
      !row.question &&
      Date.now() - this.lastUpdate > 15000
    ) {
      this.progress = recent.at;
      this.lastUpdate = Date.now();
      // Models sometimes include the progress label in the text they send.
      const update = recent.text.replace(/^(?:coding agent )?progress:\s*/i, '');
      if (update) notices.push('Coding agent progress: ' + update.slice(0, 300));
    }
    return notices.join(' ');
  }

  private observeSteering(row: Task, notices: string[]) {
    if (this.guidanceId) {
      const receipt = row.history
        .slice(-2)
        .flatMap((turn) => turn.steering ?? [])
        .find((item) => item.id === this.guidanceId);
      if (receipt && receipt.status !== 'pending') {
        notices.push(
          receipt.status === 'applied'
            ? 'Your guidance reached the coding agent.'
            : 'The run ended before your guidance arrived. You can reuse it as a follow-up.',
        );
        this.guidanceId = undefined;
      }
    }
  }

  private observeApproval(row: Task, notices: string[]) {
    if (row.approval) {
      const issued =
        this.pending?.id === row.approval.id && this.pending.phrase && this.pending.expires > Date.now();
      const eligible = this.eligible(row) && (this.remainingPhrases.length > 0 || !!issued);
      if (
        this.pending?.id !== row.approval.id ||
        !!this.pending.phrase !== eligible ||
        (eligible && this.pending.expires <= Date.now())
      ) {
        const phrase = eligible ? this.takePhrase() : '';
        this.pending = { id: row.approval.id, phrase, expires: Date.now() + 90000 };
        const tool = row.approval.tools[0];
        notices.push(
          phrase
            ? describeDecision(tool) + ' ' + decisionHint(phrase)
            : 'An approval is required. Review the request on screen.',
        );
      }
    } else this.pending = undefined;
  }

  private confirmInstruction(input: Command, cursor: number) {
    // Some Live models drop or fill in words during long pauses. Never
    // dispatch their transcript on the same utterance, even in Auto mode.
    this.proposed = undefined;
    const row = this.task ? this.host.read(this.owner, this.task) : undefined;
    if (input.kind === 'steer') {
      if (!row?.attempt || !row.steerable || row.state !== 'running' || row.approval || row.routine)
        return 'This task cannot accept guidance right now. Check its status on screen.';
    } else if (input.kind !== 'task' && (!row?.question || row.question.id !== this.questionId)) {
      return 'No matching open question.';
    }
    if (input.value.length > 600)
      return 'Please type this longer instruction so you can review it before sending.';
    this.proposed = {
      instruction: input,
      cursor,
      question: row?.question?.id,
      attempt: row?.attempt,
      permissions: JSON.stringify(row?.permissions),
      expires: Date.now() + 90_000,
    };
    return (
      (input.kind === 'steer' ? 'Guide the current run with “' : 'Check what I heard. “') +
      (input.kind === 'submit' ? 'Submit all voice answers' : input.value) +
      '” Say confirm instruction to send it or cancel instruction to discard it.'
    );
  }

  private awaitingRepair(input: Command, cursor: number) {
    // A late confirmation can follow a withdrawn, conflicting read-back.
    // It cannot save either option or close the short repair window.
    return (
      input.kind === 'confirm' &&
      !this.proposed &&
      !this.pending &&
      cursor === this.questionCursor() &&
      this.missingAnswer?.cursor === cursor &&
      this.missingAnswer.expires > Date.now()
    );
  }

  private currentStatus() {
    const { task: id, host, owner } = this;
    if (!id) return 'No task yet. Say Code task followed by your instructions.';
    const row = host.read(owner, id);
    this.questionId = row.question?.id;
    this.questions.observe(row.question);
    return (
      voiceStatus(row) +
      (row.approval ? ' Approval needed on screen.' : '') +
      (row.question ? ' ' + this.questions.current(row.question) : '')
    );
  }

  private checkInstruction(input: Command, cursor: number) {
    if (this.awaitingRepair(input, cursor)) return 'No current instruction to confirm. Say just the option name or choose on screen.';
    this.missingAnswer = undefined;
    if (input.kind === 'option' && this.proposed && this.proposed.expires > Date.now()) {
      return 'A confirmation is pending. Say confirm instruction or cancel instruction first.';
    }
    if (this.proposed?.groupOnly && input.kind !== 'confirm' && input.kind !== 'cancel') {
      this.proposed = undefined;
    }
    if (
      cursor !== this.questionCursor() &&
      !['approve', 'reject', 'task', 'status', 'cancel'].includes(input.kind)
    ) {
      return 'The question changed. Say Code status before answering again.';
    }
  }
  async handle(
    input: Command,
    requestId: string,
    check: Verify,
    verify: Verify,
    cursor = this.questionCursor(),
  ) {
    const unavailable = this.checkInstruction(input, cursor);
    if (unavailable) return unavailable;
    let command = input;
    let confirmed: typeof this.proposed;
    if (input.kind === 'confirm' || input.kind === 'cancel') {
      confirmed = this.proposed;
      this.proposed = undefined;
      if (!confirmed || Date.now() >= confirmed.expires) return 'There is no current instruction to confirm.';
      if (input.kind === 'cancel') return 'Instruction discarded.';
      command = confirmed.instruction;
    } else if (
      input.kind === 'steer' ||
      (this.confirmInput && (input.kind === 'task' || input.kind === 'answer' || input.kind === 'submit'))
    ) {
      return this.confirmInstruction(input, cursor);
    }
    const { host, owner, task: id } = this;
    if (command.kind === 'status') {
      return this.currentStatus();
    }

    try {
      return await host.write(async () => {
        await check();
        const row = id ? host.read(owner, id) : undefined;
        if (confirmed) {
          requireCode(
            Date.now() < confirmed.expires &&
              confirmed.attempt === row?.attempt &&
              confirmed.cursor === this.questionCursor() &&
              confirmed.question === row?.question?.id &&
              (!confirmed.groupOnly || (!!row?.question?.items && !row.approval)) &&
              confirmed.permissions === JSON.stringify(row?.permissions),
            'Request changed.',
            409,
          );
        }
        if (command.kind === 'approve' || command.kind === 'reject')
          return this.decide(command, row, check, verify);
        if (command.kind === 'steer') {
          // Always read back voice guidance, even in Auto. It cannot become a
          // queue entry, change permissions or decide a pending approval.
          requireCode(
            confirmed && row?.attempt && row.steerable && row.state === 'running' && !row.approval,
            'The active turn changed.',
            409,
          );
          await verify();
          await host.mutate(
            owner,
            row.id,
            'steer',
            {
              requestId,
              attempt: row.attempt,
              prompt: command.value,
            },
            true,
            undefined,
            { revalidate: check, verifySession: verify },
          );
          this.guidanceId = requestId;
          return 'Guidance pending for the next step.';
        }
        if (command.kind !== 'task') return this.answer(command, row, cursor);
        return this.submit(command.value, row, requestId, check, verify);
      });
    } catch (error) {
      if (error instanceof CodeError && error.status === 401) throw error;
      return 'Could not confirm that request. Check the current task and permissions on screen before trying again.';
    }
  }

  private async decide(
    command: Extract<Command, { kind: 'approve' | 'reject' }>,
    row: Task | undefined,
    check: Verify,
    verify: Verify,
  ) {
    const { host, owner } = this;
    const pending = this.pending;
    if (row && pending && pending.phrase !== command.value) return this.decisionRetry(row);
    requireCode(
      row?.approval &&
        pending?.id === row.approval.id &&
        pending.phrase === command.value &&
        pending.expires > Date.now() &&
        this.eligible(row),
      'Review the current request on screen.',
      409,
    );
    this.pending = undefined;
    await host.decideApproval(
      owner,
      row.id,
      { approvalId: pending.id, decision: command.kind },
      async () => {
        await check();
        await verify();
        const current = host.read(owner, row.id);
        requireCode(
          this.eligible(current) && current.approval?.id === pending.id && pending.expires > Date.now(),
          'Request changed.',
          409,
        );
      },
      'gaia-code-voice',
    );
    return command.kind === 'approve' ? 'Approved this one request.' : 'Rejected this request.';
  }

  private answer(command: AnswerCommand, row: Task | undefined, cursor: number) {
    const { host, owner } = this;
    requireCode(
      row?.question && row.question.id === this.questionId,
      'No matching open question.',
      409,
    );
    if (row.question.items) {
      if (command.kind === 'confirm' || command.kind === 'cancel') {
        return 'No matching instruction.';
      }
      // A number is only a reference to an offered choice. Read back the
      // actual label and require confirmation, including in Auto mode.
      if (command.kind === 'option') {
        const choice = this.questions.option(row.question, Number(command.value));
        if (!choice || !this.proposeGroupAction({ kind: 'answer', value: choice }, cursor)) {
          return 'No draft saved. Check the current options or say Code repeat question.';
        }
        return (
          `For question ${this.questions.draftNumber}, option ${command.value} is “${choice}”. ` +
          'Say confirm instruction to save this draft or cancel instruction to discard it.'
        );
      }
      return this.questions.handle(command, row.question, host, owner, row.id);
    }
    if (command.kind !== 'answer')
      return 'This is a single question. Say Code answer followed by your reply.';
    host.updateConversation(owner, row.id, 'answer', {
      questionId: this.questionId,
      answer: command.value,
    });
    return 'Answer sent to the coding agent.';
  }

  private async submit(prompt: string, row: Task | undefined, requestId: string, check: Verify, verify: Verify) {
    const { host, owner, target, task: id } = this;
    requireCode((row || target) && !row?.routine);
    const followUp = row?.state === 'running' ? 'queue' : 'turns';
    const kind = row ? followUp : 'create';
    const projectId = !row ? target?.projectId : undefined;
    const read = (session: string) => host.read(owner, session);
    const organization = projectId ? host.journal.organization(owner, read) : undefined;
    if (projectId)
      requireCode(
        organization?.projects.some((p) => p.id === projectId),
        'Project changed.',
        409,
      );
    if (!row && target && this.scope) {
      const allowed = host.sessionTools(host.grant(owner, target.targetId));
      requireCode(
        allowed.every((name) => this.scope?.includes(name)),
        'Tool permissions changed.',
        409,
      );
    }
    const input = row
      ? {
          attempt: row.attempt,
          version: row.version,
          permissions: row.permissions,
          model: row.model,
          reasoningEffort: row.reasoningEffort,
        }
      : target;
    const result = await host.mutate(
      owner,
      id,
      kind,
      { ...input, prompt, requestId },
      true,
      undefined,
      { revalidate: check, verifySession: verify },
    );
    requireCode('id' in result && typeof result.id === 'string');
    this.task = result.id;
    if (organization)
      host.journal.organization(owner, read, {
        action: 'assign',
        projectId,
        version: organization.version,
        sessionId: result.id,
      });
    return kind === 'queue'
      ? 'Follow-up queued for the coding agent.'
      : 'Coding task started. You can hang up and it will continue.';
  }
}
