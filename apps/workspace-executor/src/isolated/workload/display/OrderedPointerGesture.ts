import { setTimeout as delay } from 'node:timers/promises';
import { validateButtonEdges } from './PrivateGuiPayload.js';
import { PrivateGuiExitUnconfirmedError } from './PrivateGuiProcesses.js';

type Point = { x: number; y: number };
function samePoint(previous: Point | undefined, point: Point): boolean {
  return previous?.x === point.x && previous.y === point.y;
}

type NativeInput = (args: string[], signal: AbortSignal) => Promise<void>;

function nextPointerArguments(edges: Point[], applied: number, position: Point, previous: Point | undefined) {
  const args: string[] = [];
  for (let i = applied; i < edges.length; i++) {
    const edge = edges[i];
    args.push('mousemove', String(edge.x), String(edge.y), i % 2 === 0 ? 'mousedown' : 'mouseup', '1');
  }
  const last = applied < edges.length ? edges.at(-1) : previous;
  if (!samePoint(last, position)) args.push('mousemove', String(position.x), String(position.y));

  return args;
}

// Each immutable position in the prefix is one native primary-button transition,
// starting with down. Acknowledging the whole gesture uses the original command journal.
export class OrderedPointerGesture {
  private sequence = 0;
  private closed = false;
  private updated = performance.now();
  private position: Point;

  constructor(readonly id: string, private edges: Point[], start: Point) {
    this.position = edges.at(-1) ?? start;
  }

  sample(sequence: number, position: Point, close: boolean, edges: unknown): boolean {
    if (this.closed || sequence <= this.sequence) return false;
    try { validateButtonEdges(edges); } catch { return false; }
    if (edges.length < this.edges.length || this.edges.some((point, i) => !samePoint(point, edges[i]))) return false;
    if (close && edges.length % 2 !== 0) return false;
    this.sequence = sequence;
    this.position = position;
    this.edges = edges;
    this.closed = close;
    this.updated = performance.now();

    return true;
  }

  async run(input: NativeInput, signal: AbortSignal): Promise<boolean> {
    let applied = 0, held = false, uncertain = false;
    let last: Point | undefined;
    const deadline = performance.now() + 12_000;
    try {
      while (performance.now() < deadline && performance.now() - this.updated < 1600) {
        signal.throwIfAborted();
        const edges = this.edges, position = this.position, closed = this.closed;
        const args = nextPointerArguments(edges, applied, position, last);
        if (args.length) {
          // A failed batch may have applied its press before the child exited.
          held ||= edges.length > applied;
          await input(args, signal);
          applied = edges.length;
          held = applied % 2 !== 0;
          last = position;
        }
        if (closed) return true;
        await delay(4, undefined, { signal });
      }
      return false;
    } catch (error) {
      uncertain = error instanceof PrivateGuiExitUnconfirmedError;
      throw error;
    } finally {
      this.closed = true;
      if (held && !uncertain) await input(['mouseup', '1'], AbortSignal.timeout(1000));
    }
  }
}
