/**
 * L.I.F.E. Pose Detection (MediaPipe Tasks Vision, VIDEO mode, fully local model + WASM).
 *
 * Frames are taken in a requestVideoFrameCallback loop (requestAnimationFrame fallback).
 *
 * Simultaneous tracking (default): the body model and the hand model each run in their own
 * background worker (visionWorker.ts), at the same time. The page only grabs the camera frame and
 * hands it over, so buttons, the timer and the coaching text never wait for the models, the hand
 * model can run about 15 times a second without slowing the body tracking, and a camera running
 * at 60 FPS can be followed as fast as the computer allows. While a worker is busy, newer frames
 * are not queued: the newest frame is sent the moment it is free, which keeps the delay low.
 * Each frame keeps the camera's own capture time, so the compression timing stays exact.
 *
 * If workers are not available (older browsers), everything runs on the page as before.
 *
 * One person only: the model looks for up to two people (the rescuer and the person lying on
 * the floor as the dummy) and RescuerTracker keeps the rescuer, never the person lying down
 * (see person.ts). Only the rescuer is scored and drawn, and only the rescuer's hands are used.
 *
 * Model: the "full" pose model (more accurate landmarks) when the graphics processor (GPU) is
 * available; the "lite" model on the processor (CPU) fallback, so slower computers keep a
 * smooth frame rate.
 */

import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { Landmark } from '../api/types';
import { ARM_LANDMARKS, type ArmSide } from './angle';
import { inferenceSize, mapVideoPointToCanvas, prepareInferenceFrame } from './inferenceFrame';
import { analyzeHands, handTracker, FINGER_TIPS, HAND_CONNECTIONS, HAND_MODEL_PATH, HAND_RESULT_MAX_AGE_MS, NO_HANDS, type HandsAnalysis, type Point2D } from './hands';
import { RescuerTracker, rescuerHands } from './person';
import { canUseVisionWorkers, VisionWorkerClient } from './visionWorkerClient';

/** Lite model (CPU fallback, and the default for tests). */
export const POSE_MODEL_PATH = '/mediapipe/models/pose_landmarker.task';
/** Full model: more accurate landmarks, used with the GPU. */
export const POSE_MODEL_FULL_PATH = '/mediapipe/models/pose_landmarker_full.task';
export const WASM_PATH = '/mediapipe/wasm';
/** Two people: the rescuer and the person lying down as the dummy (see person.ts). */
const MAX_PEOPLE = 2;
/** With its own worker the hand model runs about 15 times a second (on the page: about 8). */
export const HAND_WORKER_INTERVAL_MS = 66;

export interface PoseFrame {
  landmarks: Landmark[] | null;
  timestamp: number;
  /** Processing time of this frame: from taking the camera frame to having its landmarks. */
  inferenceMs: number;
  /** Hand position and finger landmarks (latest hand result, at most a few frames old). */
  hands: HandsAnalysis;
  /** Other people in view who are not tracked (e.g. the person lying down as the dummy). */
  ignoredPeople: number;
}

export interface OverlayState {
  side: ArmSide | null;
  elbowLocked: boolean;
  armVisible: boolean;
  visibilityThreshold: number;
}

type FrameCallback = (frame: PoseFrame) => void;

/** Thumb, index, middle, ring, little finger. */
const FINGERTIP_COLORS = ['#ff3b5c', '#e3b657', '#3ddc84', '#4fc3f7', '#ce93d8'];

export interface ModelInfo {
  model: 'full' | 'lite';
  delegate: 'GPU' | 'CPU';
  /** 'workers': body and hands analysed at the same time in background threads. */
  thread: 'workers' | 'page';
}

class PoseManager {
  private landmarker: PoseLandmarker | null = null;
  private poseWorker: VisionWorkerClient | null = null;
  private handWorker: VisionWorkerClient | null = null;
  private handWorkerReady = false;
  private loading: Promise<void> | null = null;
  private video: HTMLVideoElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private onFrame: FrameCallback | null = null;
  private overlay: () => OverlayState = () => ({ side: null, elbowLocked: false, armVisible: false, visibilityThreshold: 0.5 });
  private rafId: number | null = null;
  private rvfcId: number | null = null;
  private lastMediaTime = -1;
  private lastTimestamp = 0;
  private lastLandmarks: Landmark[] | null = null;
  private lastHands: HandsAnalysis = NO_HANDS;
  private handsEnabled = true;
  private rescuer = new RescuerTracker();
  /** Worker mode: a frame is being prepared or analysed. */
  private inFlight = false;
  /** Worker mode: capture time of the newest frame that arrived while busy. */
  private waitingTimestamp: number | null = null;
  private lastHandsSentAt = -Infinity;
  private workerHands: { hands: Point2D[][]; at: number } = { hands: [], at: -Infinity };
  /** Bumped by stop(): results of frames from an earlier run are dropped. */
  private generation = 0;
  /** Which model and processor are in use (shown in diagnostics). */
  modelInfo: ModelInfo | null = null;

  get isLoaded(): boolean {
    return this.landmarker !== null || this.poseWorker !== null;
  }

  /** Finger tracking can be turned off on slow computers; the wrist-based hand check still works. */
  setHandsEnabled(enabled: boolean): void {
    this.handsEnabled = enabled;
    if (!this.isLoaded) return; // started by initialize()
    if (this.poseWorker) {
      if (enabled) this.startHandWorker();
      else this.stopHandWorker();
      return;
    }
    if (enabled) void handTracker.initialize();
    else handTracker.reset();
  }

  /** Load the models once (background workers first, then on the page). Safe to call repeatedly. */
  initialize(fullModelPath = POSE_MODEL_FULL_PATH, liteModelPath = POSE_MODEL_PATH): Promise<void> {
    if (this.isLoaded) return Promise.resolve();
    if (this.loading) return this.loading;

    this.loading = (async () => {
      if (canUseVisionWorkers()) {
        let worker: VisionWorkerClient | null = null;
        try {
          worker = new VisionWorkerClient('pose', { wasmPath: WASM_PATH, modelPath: fullModelPath, fallbackModelPath: liteModelPath, maxPeople: MAX_PEOPLE });
          const info = await worker.ready;
          this.poseWorker = worker;
          this.modelInfo = { ...info, thread: 'workers' };
          // Finger tracking loads in the background; pose tracking never waits for it.
          if (this.handsEnabled) this.startHandWorker();
          return;
        } catch (error) {
          worker?.terminate();
          console.warn('Background tracking unavailable, tracking on the page instead:', error);
        }
      }
      await this.initializeOnPage(fullModelPath, liteModelPath);
    })().catch(error => {
      this.loading = null;
      throw new Error(`Could not load the body-tracking model: ${error instanceof Error ? error.message : String(error)}`);
    });

    return this.loading;
  }

  /** Models on the page itself (no workers): GPU with the full model, CPU with the lite model. */
  private async initializeOnPage(fullModelPath = POSE_MODEL_FULL_PATH, liteModelPath = POSE_MODEL_PATH): Promise<void> {
    const vision = await FilesetResolver.forVisionTasks(WASM_PATH);
    const options = {
      runningMode: 'VIDEO' as const,
      numPoses: MAX_PEOPLE,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    };
    try {
      this.landmarker = await PoseLandmarker.createFromOptions(vision, {
        ...options,
        baseOptions: { modelAssetPath: fullModelPath, delegate: 'GPU' },
      });
      this.modelInfo = { model: 'full', delegate: 'GPU', thread: 'page' };
    } catch {
      this.landmarker = await PoseLandmarker.createFromOptions(vision, {
        ...options,
        baseOptions: { modelAssetPath: liteModelPath, delegate: 'CPU' },
      });
      this.modelInfo = { model: 'lite', delegate: 'CPU', thread: 'page' };
    }
    if (this.handsEnabled) void handTracker.initialize();
  }

  private startHandWorker(): void {
    if (this.handWorker && !this.handWorker.broken) return;
    if (!canUseVisionWorkers()) {
      void handTracker.initialize();
      return;
    }
    const worker = new VisionWorkerClient('hands', { wasmPath: WASM_PATH, modelPath: HAND_MODEL_PATH, maxPeople: MAX_PEOPLE });
    this.handWorker = worker;
    this.handWorkerReady = false;
    worker.ready
      .then(() => { if (this.handWorker === worker) this.handWorkerReady = true; })
      .catch(error => {
        if (this.handWorker !== worker) return;
        console.warn('Background hand tracking unavailable, using the page instead:', error);
        this.handWorker = null;
        void handTracker.initialize();
      });
  }

  private stopHandWorker(): void {
    this.handWorker?.terminate();
    this.handWorker = null;
    this.handWorkerReady = false;
    this.workerHands = { hands: [], at: -Infinity };
    handTracker.reset();
  }

  start(video: HTMLVideoElement, canvas: HTMLCanvasElement | null, onFrame: FrameCallback, overlay?: () => OverlayState): void {
    if (!this.isLoaded) throw new Error('Body tracking is not loaded yet');
    this.stop();
    this.video = video;
    this.canvas = canvas;
    this.onFrame = onFrame;
    if (overlay) this.overlay = overlay;
    this.schedule();
  }

  stop(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    if (this.rvfcId !== null && this.video?.cancelVideoFrameCallback) this.video.cancelVideoFrameCallback(this.rvfcId);
    this.generation += 1;
    this.rafId = null;
    this.rvfcId = null;
    this.video = null;
    this.onFrame = null;
    this.lastMediaTime = -1;
    this.lastLandmarks = null;
    this.lastHands = NO_HANDS;
    this.inFlight = false;
    this.waitingTimestamp = null;
    this.lastHandsSentAt = -Infinity;
    this.workerHands = { hands: [], at: -Infinity };
    this.rescuer.reset();
    handTracker.reset();
    if (this.canvas) this.canvas.getContext('2d')?.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.canvas = null;
  }

  private schedule(): void {
    const video = this.video;
    if (!video) return;
    if (typeof video.requestVideoFrameCallback === 'function') {
      this.rvfcId = video.requestVideoFrameCallback((now, metadata) => {
        this.rvfcId = null;
        // captureTime is the camera's own timestamp when available (most accurate for cadence).
        const frameTime = (metadata as VideoFrameCallbackMetadata & { captureTime?: number }).captureTime ?? now;
        this.process(frameTime, metadata.mediaTime);
        this.schedule();
      });
    } else {
      this.rafId = requestAnimationFrame(now => {
        this.rafId = null;
        this.process(now, video.currentTime);
        this.schedule();
      });
    }
  }

  private process(frameTime: number, mediaTime: number): void {
    const video = this.video;
    if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    if (mediaTime === this.lastMediaTime) return;
    this.lastMediaTime = mediaTime;

    // detectForVideo requires strictly increasing timestamps.
    const timestamp = Math.max(frameTime, this.lastTimestamp + 1);
    this.lastTimestamp = timestamp;

    if (this.poseWorker) {
      if (this.inFlight) this.waitingTimestamp = timestamp; // sent as soon as the worker is free
      else this.submit(timestamp);
      return;
    }
    this.processOnPage(video, timestamp);
  }

  /** Worker mode: hand the frame to the body worker (and, when due, to the hand worker). */
  private submit(timestamp: number): void {
    const video = this.video;
    const worker = this.poseWorker;
    if (!video || !worker) return;
    const generation = this.generation;
    const started = performance.now();
    const { width, height } = inferenceSize(video);
    this.inFlight = true;

    createImageBitmap(video, { resizeWidth: width, resizeHeight: height, resizeQuality: 'low' })
      .then(bitmap => {
        if (generation !== this.generation) {
          bitmap.close();
          return null;
        }
        this.sendHands(bitmap, timestamp, generation);
        return worker.detect(bitmap, timestamp);
      })
      .then(result => {
        if (!result || generation !== this.generation) return;
        this.finish(result.landmarks as Landmark[][], started, timestamp);
      })
      .catch(error => {
        if (generation !== this.generation) return;
        console.error('Pose detection error:', error);
        if (worker.broken) void this.fallBackToPage();
      })
      .finally(() => {
        if (generation !== this.generation) return;
        this.inFlight = false;
        const waiting = this.waitingTimestamp;
        this.waitingTimestamp = null;
        if (waiting !== null && this.poseWorker) this.submit(waiting);
      });
  }

  private sendHands(bitmap: ImageBitmap, timestamp: number, generation: number): void {
    const worker = this.handWorker;
    if (!this.handsEnabled || !worker || !this.handWorkerReady || worker.busy) return;
    if (timestamp - this.lastHandsSentAt < HAND_WORKER_INTERVAL_MS) return;
    this.lastHandsSentAt = timestamp;
    createImageBitmap(bitmap)
      .then(copy => worker.detect(copy, timestamp))
      .then(result => {
        if (generation !== this.generation || timestamp < this.workerHands.at) return;
        this.workerHands = { hands: result.landmarks.map(hand => hand.map(p => ({ x: p.x, y: p.y }))), at: timestamp };
      })
      .catch(error => {
        if (worker.broken && this.handWorker === worker) {
          console.warn('Background hand tracking stopped, using the page instead:', error);
          this.handWorker = null;
          void handTracker.initialize();
        }
      });
  }

  /** A worker stopped working mid-session: load the models on the page and carry on. */
  private async fallBackToPage(): Promise<void> {
    const worker = this.poseWorker;
    if (!worker) return;
    this.poseWorker = null;
    worker.terminate();
    this.stopHandWorker();
    try {
      await this.initializeOnPage();
    } catch (error) {
      console.error('Body tracking could not be restarted:', error);
    }
  }

  /** Page mode: both models run here, one after the other. */
  private processOnPage(video: HTMLVideoElement, timestamp: number): void {
    const landmarker = this.landmarker;
    if (!landmarker) return; // still loading after a fallback
    let people: Landmark[][] = [];
    const started = performance.now();
    const frame = prepareInferenceFrame(video);
    try {
      people = landmarker.detectForVideo(frame, Math.round(timestamp)).landmarks as Landmark[][];
    } catch (error) {
      console.error('Pose detection error:', error);
    }
    this.finish(people, started, timestamp, frame);
  }

  /** started: when the camera frame was taken, so the reported time covers body AND hands. */
  private finish(people: Landmark[][], started: number, timestamp: number, pageFrame?: HTMLVideoElement | HTMLCanvasElement): void {
    const landmarks = this.rescuer.select(people, timestamp);

    let handPoints: Point2D[][] = [];
    if (this.handsEnabled) {
      let latest: { hands: Point2D[][]; at: number } | null = null;
      if (this.handWorker) latest = this.workerHands;
      else if (handTracker.isLoaded && this.video) latest = handTracker.update(pageFrame ?? prepareInferenceFrame(this.video), timestamp);
      // Only the rescuer's hands: the lying person's hands are never counted or drawn.
      if (latest && timestamp - latest.at <= HAND_RESULT_MAX_AGE_MS) handPoints = rescuerHands(latest.hands, landmarks);
    }
    const hands = analyzeHands(handPoints, landmarks, this.overlay().visibilityThreshold);
    const inferenceMs = performance.now() - started;

    this.lastLandmarks = landmarks;
    this.lastHands = hands;
    this.onFrame?.({ landmarks, timestamp, inferenceMs, hands, ignoredPeople: this.rescuer.ignored });
    this.draw();
  }

  private draw(): void {
    const canvas = this.canvas;
    const video = this.video;
    if (!canvas || !video) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const pixelRatio = window.devicePixelRatio || 1;
    const width = Math.round((canvas.clientWidth || video.videoWidth) * pixelRatio);
    const height = Math.round((canvas.clientHeight || video.videoHeight) * pixelRatio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const landmarks = this.lastLandmarks;
    if (!landmarks || !video.videoWidth) return;
    const { side, elbowLocked, armVisible, visibilityThreshold } = this.overlay();

    ctx.save();
    // Mirror to match the mirrored video preview.
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);

    const point = (landmark: Landmark) => mapVideoPointToCanvas(video, canvas, landmark.x, landmark.y);
    const visible = (landmark?: Landmark) => Boolean(landmark) && (landmark!.visibility ?? 0) > visibilityThreshold * 0.7;

    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.lineWidth = 2 * pixelRatio;
    ctx.beginPath();
    for (const connection of PoseLandmarker.POSE_CONNECTIONS) {
      const start = landmarks[connection.start];
      const end = landmarks[connection.end];
      if (connection.start < 11 || connection.end < 11) continue; // skip face lines
      if (visible(start) && visible(end)) {
        const a = point(start);
        const b = point(end);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
    }
    ctx.stroke();

    // Highlight the tracked arm: green when locked, red when bent.
    if (side && armVisible) {
      const arm = ARM_LANDMARKS[side];
      const joints = [landmarks[arm.shoulder], landmarks[arm.elbow], landmarks[arm.wrist]];
      ctx.strokeStyle = elbowLocked ? '#3ddc84' : '#ff3b5c';
      ctx.lineWidth = 6 * pixelRatio;
      ctx.beginPath();
      joints.forEach((joint, index) => {
        const p = point(joint);
        if (index === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      for (const joint of joints) {
        const p = point(joint);
        ctx.beginPath();
        ctx.arc(p.x, p.y, 6 * pixelRatio, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    this.drawHands(ctx, video, canvas, pixelRatio);
    ctx.restore();
  }

  /** Finger skeletons: gold when the hands are stacked, white otherwise; colored fingertips. */
  private drawHands(ctx: CanvasRenderingContext2D, video: HTMLVideoElement, canvas: HTMLCanvasElement, pixelRatio: number): void {
    const { hands, stacked } = this.lastHands;
    if (hands.length === 0) return;
    const point = (p: { x: number; y: number }) => mapVideoPointToCanvas(video, canvas, p.x, p.y);
    ctx.lineWidth = 2.5 * pixelRatio;
    ctx.strokeStyle = stacked ? '#e3b657' : 'rgba(255, 255, 255, 0.85)';
    for (const hand of hands) {
      ctx.beginPath();
      for (const { start, end } of HAND_CONNECTIONS) {
        const a = point(hand[start]);
        const b = point(hand[end]);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
      FINGER_TIPS.forEach((tip, index) => {
        const p = point(hand[tip]);
        ctx.fillStyle = FINGERTIP_COLORS[index];
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4 * pixelRatio, 0, Math.PI * 2);
        ctx.fill();
      });
    }
  }
}

export const pose = new PoseManager();
