// Loaded only in the disposable backend after it restarts. Timers still run at real speed.
// Move constructor, function, and static Date.now reads together without changing the host clock.
const RealDate = globalThis.Date;
const now = () => RealDate.now() + 180 * 86_400_000;
globalThis.Date = new Proxy(RealDate, {
  apply: () => new RealDate(now()).toString(),
  construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [now()], newTarget),
  get: (target, key, receiver) => key === 'now' ? now : Reflect.get(target, key, receiver),
});
