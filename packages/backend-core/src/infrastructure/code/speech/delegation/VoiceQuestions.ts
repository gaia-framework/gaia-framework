import {
  requireCode,
  type PendingQuestion,
  type QuestionItem,
} from '../../../../modules/code/domain/Session.js';
import type { CodeHost } from '../../CodeHost.js';

const actions = {
  'skip question': 'skip',
  'next question': 'next',
  'previous question': 'previous',
  'repeat question': 'repeat',
  'review answers': 'review',
  'submit answers': 'submit',
} as const;
type GroupAction = (typeof actions)[keyof typeof actions] | 'go';
export type QuestionCommand = { kind: GroupAction; value: string };
export type OptionCommand = { kind: 'option'; value: string };

export function questionCommand(input: string): QuestionCommand | OptionCommand | undefined {
  // Duplex sometimes drops the first word. Only this exact, read-only
  // request can omit "Code". Never infer navigation, edits or submission.
  if (/^repeat[,.]?\s+(?:the\s+)?question[.!?]?$/i.test(input)) {
    return { kind: 'repeat', value: 'current' };
  }

  const match = /^(?:gaia[\s,]+)?code[\s,:.-]+([a-z]+)[\s,:.-]+([a-z]+|[1-5])[.!]?$/i.exec(input);
  if (!match) return;
  const phrase = (match[1] + ' ' + match[2]).toLowerCase();
  if (Object.hasOwn(actions, phrase)) return { kind: actions[phrase as keyof typeof actions], value: '' };

  const target = match[1].toLowerCase();
  if (target !== 'question' && target !== 'option') return;
  const value = match[2].toLowerCase();
  const words = ['one', 'two', 'three', 'four', 'five'];
  const number = words.indexOf(value) + 1 || Number(value);
  if (number >= 1 && number <= 5) {
    return { kind: target === 'option' ? 'option' : 'go', value: String(number) };
  }
}

function resolved(item: QuestionItem) {
  return item.skipped || !!item.draft;
}

function review(items: QuestionItem[]) {
  const open = items.findIndex((item) => !resolved(item));
  const summary = items
    .map((item, i) => {
      const answer = item.skipped ? 'Skipped' : item.draft || 'Unanswered';
      return i + 1 + '. ' + answer + (/[.?!,:;。？！]$/u.test(answer) ? '' : '.');
    })
    .join(' ');
  const next =
    open < 0
      ? 'Say Code submit answers to send these voice drafts, or Code question followed by a number to edit.'
      : 'Say Code question ' + (open + 1) + ' to continue.';
  if (summary.length > 730) {
    return 'Review your longer voice drafts on screen before sending. ' + next;
  }
  return 'Voice drafts. ' + summary + ' ' + next;
}

// The cursor belongs to one call. Only confirmed voice drafts are saved
// with the question. Navigating never grants a tool permission or sends data.
export class VoiceQuestions {
  private position = 0;
  private snapshot?: string;
  private generation = 0;
  private openItem?: QuestionItem;

  get cursor() {
    return this.generation;
  }

  get draftNumber() {
    return this.openItem ? this.position + 1 : undefined;
  }

  get hasOptions() {
    return !!this.openItem?.options.length;
  }

  option(question: PendingQuestion, number: number) {
    if (this.snapshot !== JSON.stringify(question)) return;
    return this.openItem?.options[number - 1];
  }

  matchChoice(text: string) {
    const spoken = text.trim().replace(/[.!]$/, '').toLowerCase();
    const matches = this.openItem?.options.filter((option) => option.toLowerCase() === spoken);
    return matches?.length === 1 ? matches[0] : undefined;
  }

  observe(question?: PendingQuestion) {
    const key = question && JSON.stringify(question);
    if (this.snapshot === key) return '';
    this.snapshot = key;
    this.generation++;
    this.position = 0;
    this.openItem = undefined;
    if (!question) return '';
    if (question.items) {
      const first = question.items.findIndex((item) => !resolved(item));
      // Resume a completed group in review, just as after its last answer.
      // Editing a saved draft requires selecting a question first.
      this.position = first < 0 ? question.items.length : first;
    }
    return this.current(question);
  }

  current(question: PendingQuestion, explain = true) {
    const items = question.items;
    const item = items?.[this.position];
    this.openItem = item && !resolved(item) ? item : undefined;
    if (!items) return 'The coding agent asks: ' + question.text + ' Say Code answer followed by your reply.';
    if (!item) return review(items);
    const choices = item.options.length ? ' Options: ' + item.options.join(', ') + '.' : '';
    const draft = item.draft ? ' A draft is saved.' : '';
    const saved = item.skipped ? ' Skipped.' : draft;
    const hint = this.hasOptions
      ? ' Say Code option and its number, Code answer and your reply, or Code skip question.'
      : ' Say Code answer followed by your reply, or Code skip question.';
    return (
      'Question ' +
      (this.position + 1) +
      ' of ' +
      items.length +
      '. ' +
      item.text +
      choices +
      saved +
      (explain ? hint : '')
    );
  }

  handle(
    command: QuestionCommand | { kind: 'answer'; value: string },
    question: PendingQuestion,
    host: CodeHost,
    owner: string,
    task: string,
  ) {
    const items = question.items;
    requireCode(items && this.snapshot === JSON.stringify(question), 'Question changed.', 409);
    if (command.kind === 'repeat') {
      if (command.value === 'current' && !this.openItem) {
        return 'No unanswered question selected. Say Code review answers to check your drafts.';
      }
      return this.current(question);
    }

    if (command.kind === 'review') return review(items);
    if (command.kind === 'submit') {
      if (!items.every(resolved)) return 'Answer or skip every question first. ' + review(items);
      host.updateConversation(owner, task, 'answer', {
        questionId: question.id,
        answers: items.map(({ id, draft, skipped }) =>
          skipped ? { id, skip: true } : { id, answer: draft },
        ),
      });
      this.observe();
      return 'Submitted all ' + items.length + ' responses to the coding agent.';
    }
    if (command.kind === 'answer' || command.kind === 'skip') {
      return this.saveChoice(host, owner, task, question, { kind: command.kind, value: command.value });
    }

    return this.navigate(question, command);
  }

  private saveChoice(host: CodeHost, owner: string, task: string, question: PendingQuestion, command: { kind: 'skip' | 'answer'; value: string }) {
    const items = question.items!;
    const item = items[this.position];
    if (!item) return review(items);
    const updated = host.draftSpokenAnswer(
      owner,
      task,
      question.id,
      item.id,
      command.kind === 'skip' ? null : command.value,
    );
    this.snapshot = JSON.stringify(updated);
    this.generation++;
    const drafts = updated.items!;
    const remaining = drafts.findIndex((item, i) => i > this.position && !resolved(item));
    const next = remaining < 0 ? drafts.findIndex((item) => !resolved(item)) : remaining;
    this.position = next < 0 ? items.length : next;
    const result = command.kind === 'skip' ? 'Skipped. ' : 'Draft saved. ';
    // Repeating command examples after every answer can mask the caller
    // saying the same words over playback. Keep help on open and repeat.
    return result + this.current(updated, false);
  }

  private navigate(question: PendingQuestion, command: QuestionCommand) {
    const items = question.items!;
    let target = this.position;
    if (command.kind === 'go') target = Number(command.value) - 1;
    else if (command.kind === 'next') target++;
    else if (command.kind === 'previous') target--;
    if (target < 0 || target >= items.length) {
      if (command.kind === 'next') return review(items);
      return 'Choose a question from 1 to ' + items.length + '.';
    }
    this.position = target;
    this.generation++;
    return this.current(question);
  }
}
