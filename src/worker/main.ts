/**
 * Worker entry. Started by the UI as an inline (blob:) worker, so it inherits the page's Content Security Policy
 * (see vite.config.ts) - one fresh worker per comparison.
 */
import { createDispatcher } from './dispatcher.ts';
import { createHandlers } from './handlers.ts';
import type { ClientMessage, WorkerMessage } from './protocol.ts';

/** The parts of the worker scope used here (the project compiles against the DOM lib, not the WebWorker lib). */
interface WorkerScope {
  postMessage(message: WorkerMessage, transfer: Transferable[]): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<ClientMessage>) => void): void;
}

const scope = self as unknown as WorkerScope;
const dispatcher = createDispatcher(createHandlers(), (message, transfer = []) => scope.postMessage(message, transfer));
scope.addEventListener('message', (event) => dispatcher.receive(event.data));
