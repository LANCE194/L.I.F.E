/// <reference lib="webworker" />
/**
 * L.I.F.E. Vision worker: runs ONE MediaPipe model (pose or hands) on its own thread.
 *
 * The page starts two of these, one for the body (pose) and one for the hands, so both models
 * run at the same time instead of one after the other, and the page itself (buttons, timer,
 * coaching text) never waits for them. Each camera frame arrives as an ImageBitmap that is
 * closed as soon as it has been analysed. Nothing leaves the computer.
 */

import { FilesetResolver, HandLandmarker, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { VisionWorkerRequest, VisionWorkerResponse, WorkerLandmark } from './visionWorkerProtocol';

const scope = self as unknown as DedicatedWorkerGlobalScope;

type Detector = {
  detectForVideo(frame: ImageBitmap, timestamp: number): { landmarks: { x: number; y: number; z: number; visibility?: number }[][] };
  close(): void;
};

let detector: Detector | null = null;
let lastTimestamp = 0;

function post(message: VisionWorkerResponse) {
  scope.postMessage(message);
}

async function create(request: Extract<VisionWorkerRequest, { type: 'init' }>): Promise<void> {
  // true = the ES-module build of the MediaPipe runtime, the one that loads inside a module worker.
  const vision = await FilesetResolver.forVisionTasks(request.wasmPath, true);
  const attempts: { model: 'full' | 'lite'; path: string; delegate: 'GPU' | 'CPU' }[] = request.task === 'pose'
    ? [
        { model: 'full', path: request.modelPath, delegate: 'GPU' },
        { model: 'lite', path: request.fallbackModelPath ?? request.modelPath, delegate: 'CPU' },
      ]
    : [
        { model: 'full', path: request.modelPath, delegate: 'GPU' },
        { model: 'full', path: request.modelPath, delegate: 'CPU' },
      ];

  let lastError: unknown = null;
  for (const attempt of attempts) {
    try {
      const baseOptions = { modelAssetPath: attempt.path, delegate: attempt.delegate };
      detector = request.task === 'pose'
        ? await PoseLandmarker.createFromOptions(vision, {
            baseOptions,
            runningMode: 'VIDEO',
            numPoses: request.maxPeople,
            minPoseDetectionConfidence: 0.5,
            minPosePresenceConfidence: 0.5,
            minTrackingConfidence: 0.5,
          })
        : await HandLandmarker.createFromOptions(vision, {
            baseOptions,
            runningMode: 'VIDEO',
            numHands: 2,
            minHandDetectionConfidence: 0.4,
            minHandPresenceConfidence: 0.4,
            minTrackingConfidence: 0.4,
          });
      post({ type: 'ready', model: attempt.model, delegate: attempt.delegate });
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('The model could not be loaded');
}

function detect(request: Extract<VisionWorkerRequest, { type: 'detect' }>): void {
  const { frame, timestamp, id } = request;
  try {
    if (!detector) throw new Error('The model is not loaded');
    // detectForVideo needs strictly increasing timestamps.
    const ts = Math.max(Math.round(timestamp), lastTimestamp + 1);
    lastTimestamp = ts;
    const started = performance.now();
    const result = detector.detectForVideo(frame, ts);
    const inferenceMs = performance.now() - started;
    const people: WorkerLandmark[][] = result.landmarks.map(points =>
      points.map(p => ({ x: p.x, y: p.y, z: p.z, visibility: p.visibility ?? 0 })));
    post({ type: 'result', id, landmarks: people, inferenceMs });
  } catch (error) {
    post({ type: 'result', id, landmarks: [], inferenceMs: 0, error: error instanceof Error ? error.message : String(error) });
  } finally {
    frame.close();
  }
}

scope.onmessage = (event: MessageEvent<VisionWorkerRequest>) => {
  const request = event.data;
  if (request.type === 'init') {
    create(request).catch(error => post({ type: 'error', message: error instanceof Error ? error.message : String(error) }));
  } else if (request.type === 'detect') {
    detect(request);
  } else if (request.type === 'close') {
    detector?.close();
    detector = null;
    scope.close();
  }
};
