import type {ChildProcess} from 'node:child_process';

const signals = ['SIGHUP', 'SIGINT', 'SIGTERM'] as const;
type HostSignal = (typeof signals)[number];
const isHostSignal = (event: string | symbol): event is HostSignal =>
  signals.some((signal) => signal === event);

// Bundled or separately installed copies must share one set of signal handlers.
const trackerKey = Symbol.for('tinyexec.trackChild');
type TrackChild = (child: ChildProcess) => void;
const host = process as NodeJS.Process & {[trackerKey]?: TrackChild};

function createTracker(): TrackChild {
  const children = new Set<ChildProcess>();
  const terminate = () => {
    for (const child of children) child.kill('SIGKILL');
  };
  const onSignal = (signal: HostSignal, signum?: number) => {
    // Node supplies the signal number for OS signals. Applications can also emit the event.
    if (typeof signum !== 'number') return;
    host.removeListener(signal, onSignal);
    terminate();
    host.kill(host.pid, signal);
  };

  // Yield to application handlers, including one-shot handlers that do asynchronous
  // work. Restore the default-exit fallback when the application removes its last one.
  const onAdd = (event: string | symbol, listener: unknown) => {
    if (isHostSignal(event) && listener !== onSignal) {
      host.removeListener(event, onSignal);
    }
  };
  const onRemove = (event: string | symbol, listener: unknown) => {
    if (
      isHostSignal(event) &&
      listener !== onSignal &&
      host.listenerCount(event) === 0
    ) {
      host.on(event, onSignal);
    }
  };

  return (child) => {
    children.add(child);
    if (children.size === 1) {
      // Remove our fallback before Node starts watching a newly added application handler.
      host.prependListener('newListener', onAdd);
      host.on('removeListener', onRemove);
      host.on('exit', terminate);
      for (const signal of signals) {
        if (host.listenerCount(signal) === 0) host.on(signal, onSignal);
      }
    }
    child.once('exit', () => {
      children.delete(child);
      if (children.size > 0) return;
      host.removeListener('newListener', onAdd);
      host.removeListener('removeListener', onRemove);
      host.removeListener('exit', terminate);
      for (const signal of signals) host.removeListener(signal, onSignal);
      Reflect.deleteProperty(host, trackerKey);
    });
  };
}

export function trackChild(child: ChildProcess): void {
  const track = (host[trackerKey] ??= createTracker());
  track(child);
}
