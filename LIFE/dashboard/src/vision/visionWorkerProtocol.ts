/** Messages between the page and a vision worker (see visionWorker.ts). */

export interface WorkerLandmark {
  x: number;
  y: number;
  z: number;
  visibility: number;
}

export type VisionTask = 'pose' | 'hands';

export type VisionWorkerRequest =
  | {
      type: 'init';
      task: VisionTask;
      wasmPath: string;
      /** Pose: the full model (tried on the GPU). Hands: the hand model. */
      modelPath: string;
      /** Pose: the lite model used on the CPU fallback. */
      fallbackModelPath?: string;
      /** Pose: how many people to look for. */
      maxPeople: number;
    }
  | { type: 'detect'; id: number; frame: ImageBitmap; timestamp: number }
  | { type: 'close' };

export type VisionWorkerResponse =
  | { type: 'ready'; model: 'full' | 'lite'; delegate: 'GPU' | 'CPU' }
  | { type: 'error'; message: string }
  | { type: 'result'; id: number; landmarks: WorkerLandmark[][]; inferenceMs: number; error?: string };
