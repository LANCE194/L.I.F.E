/**
 * Page side of a vision worker: starts it, sends camera frames, returns the landmarks.
 *
 * One frame at a time per worker: while a worker is busy, newer frames are not queued (that would
 * only add delay); the caller sends the newest frame as soon as the worker is free.
 */

import type { VisionTask, VisionWorkerRequest, VisionWorkerResponse, WorkerLandmark } from './visionWorkerProtocol';

export interface WorkerDetection {
  landmarks: WorkerLandmark[][];
  /** Time from sending the frame to getting the result back (includes the model's own time). */
  roundTripMs: number;
}

/** Workers that can run MediaPipe need module workers, OffscreenCanvas and ImageBitmap. */
export function canUseVisionWorkers(): boolean {
  // Troubleshooting switch: localStorage "life_tracking_on_page" = "1" runs everything on the page.
  try {
    if (localStorage.getItem('life_tracking_on_page') === '1') return false;
  } catch {
    // storage blocked
  }
  return typeof Worker !== 'undefined'
    && typeof OffscreenCanvas !== 'undefined'
    && typeof createImageBitmap === 'function';
}

const READY_TIMEOUT_MS = 30_000;

export class VisionWorkerClient {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<number, { resolve: (value: WorkerDetection) => void; reject: (error: Error) => void; sentAt: number }>();
  private failed: Error | null = null;
  readonly ready: Promise<{ model: 'full' | 'lite'; delegate: 'GPU' | 'CPU' }>;

  constructor(private task: VisionTask, init: Omit<Extract<VisionWorkerRequest, { type: 'init' }>, 'type' | 'task'>) {
    this.worker = new Worker(new URL('./visionWorker.ts', import.meta.url), { type: 'module' });
    this.ready = new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error(`The ${task} model took too long to load`)), READY_TIMEOUT_MS);
      this.worker.onmessage = (event: MessageEvent<VisionWorkerResponse>) => {
        const message = event.data;
        if (message.type === 'ready') {
          window.clearTimeout(timer);
          resolve({ model: message.model, delegate: message.delegate });
        } else if (message.type === 'error') {
          window.clearTimeout(timer);
          this.fail(new Error(message.message));
          reject(this.failed!);
        } else if (message.type === 'result') {
          const entry = this.pending.get(message.id);
          if (!entry) return;
          this.pending.delete(message.id);
          if (message.error) entry.reject(new Error(message.error));
          else entry.resolve({ landmarks: message.landmarks, roundTripMs: performance.now() - entry.sentAt });
        }
      };
      this.worker.onerror = event => {
        window.clearTimeout(timer);
        event.preventDefault();
        this.fail(new Error(event.message || `The ${task} worker stopped`));
        reject(this.failed!);
      };
    });
    // Avoid an "unhandled rejection" when nobody awaits a failed start.
    this.ready.catch(() => undefined);
    this.worker.postMessage({ type: 'init', task, ...init } satisfies VisionWorkerRequest);
  }

  get busy(): boolean {
    return this.pending.size > 0;
  }

  get broken(): boolean {
    return this.failed !== null;
  }

  /** Analyse one frame. The bitmap is handed over to the worker (it can no longer be used here). */
  detect(frame: ImageBitmap, timestamp: number): Promise<WorkerDetection> {
    if (this.failed) {
      frame.close();
      return Promise.reject(this.failed);
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, sentAt: performance.now() });
      this.worker.postMessage({ type: 'detect', id, frame, timestamp } satisfies VisionWorkerRequest, [frame]);
    });
  }

  terminate(): void {
    try {
      this.worker.postMessage({ type: 'close' } satisfies VisionWorkerRequest);
    } catch {
      // already gone
    }
    window.setTimeout(() => this.worker.terminate(), 500);
    this.fail(new Error(`The ${this.task} worker was closed`));
  }

  private fail(error: Error): void {
    this.failed = this.failed ?? error;
    for (const entry of this.pending.values()) entry.reject(this.failed);
    this.pending.clear();
  }
}
