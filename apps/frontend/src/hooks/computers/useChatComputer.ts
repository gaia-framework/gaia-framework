import { useEffect, useState } from 'react';
import type { Computer } from '@gaia-framework/browser-sdk';
import type { ComputersService } from '../../services/ComputersService';
import { canSelectComputer, computerDisplayStatus, isComputerRecoveryRequired } from './computerAvailability';

const recoveryCheckDelays = [5_000, 10_000, 20_000, 40_000, 60_000];

export interface SelectedComputerObservation {
  status: 'checking' | 'ready' | 'recovering' | 'offline' | 'revoked' | 'unavailable';
  name?: string;
  preparation?: 'Stopped' | 'Preparing' | 'Waiting for capacity';
}

export function observeSelection(computer: Computer): SelectedComputerObservation {
  const selectable = canSelectComputer(computer);
  if (!selectable && isComputerRecoveryRequired(computer)) {
    const state = computerDisplayStatus(computer);
    return { status: state === 'offline' || state === 'revoked' ? state : 'recovering', name: computer.name };
  }
  let preparation: SelectedComputerObservation['preparation'];
  if (computer.hosted && computer.status === 'stopped') preparation = 'Stopped';
  if (computer.hosted && computer.status === 'starting') {
    preparation = computer.hostedCapacityLimit ? 'Waiting for capacity' : 'Preparing';
  }

  return { status: selectable ? 'ready' : 'unavailable', name: computer.name, preparation };
}

/** One owner-checked read for the selected Computer, with finite rechecks of an explicit recovery state. */
export function useSelectedComputer(service: ComputersService | undefined, ownerId: string | undefined,
  id: string): (SelectedComputerObservation & { refresh(): void }) | undefined {
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<SelectedComputerObservation & {
    ownerId: string; id: string; service: ComputersService;
  }>();
  useEffect(() => {
    if (!id || !ownerId || !service) return;
    let active = true, revision = 0, nextDelay = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const publish = (status: SelectedComputerObservation['status'], name?: string, preparation?: SelectedComputerObservation['preparation']) => {
      setView(previous => {
        const current = previous?.service === service && previous.ownerId === ownerId && previous.id === id ? previous : undefined;
        if ((current?.status === 'recovering' || current?.status === 'offline') && status === 'checking') return current;
        return { service, ownerId, id, status, name: name ?? current?.name, preparation };
      });
    };
    const recheck = (observation: SelectedComputerObservation) => {
      if (document.hidden) return;
      let delay: number | undefined;
      if ((observation.status === 'recovering' || observation.status === 'offline') && nextDelay < recoveryCheckDelays.length) delay = recoveryCheckDelays[nextDelay++];
      else if (observation.preparation) delay = observation.preparation === 'Stopped' ? 10_000 : 5_000;
      if (delay !== undefined) timer = setTimeout(() => void read(true), delay);
    };
    const read = async (background = false) => {
      clearTimeout(timer);
      const request = ++revision;
      if (!background) publish('checking');
      try {
        const computer = await service.inspect(id);
        if (!active || revision !== request) return;
        if (computer.id !== id || computer.userId !== ownerId) throw new Error('Computer observation differs.');
        const observation = observeSelection(computer);
        publish(observation.status, observation.name, observation.preparation);
        recheck(observation);
      } catch {
        if (active && revision === request) publish('unavailable');
      }
    };
    const refresh = () => { void read(); };
    const disconnected = () => {
      revision++;
      clearTimeout(timer);
      publish('unavailable');
    };
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('offline', disconnected);
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', disconnected);
    };
  }, [id, ownerId, service, attempt]);

  if (!id || !ownerId || !service) return undefined;
  const observed = view?.id === id && view.service === service && view.ownerId === ownerId ? view : { status: 'checking' as const };
  return { ...observed, refresh: () => setAttempt(previous => previous + 1) };
}
