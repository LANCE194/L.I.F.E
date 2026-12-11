// The pose model works on 256x256 images internally, so a 640 px wide frame loses nothing while
// the per-frame downscale and GPU upload are about 35% smaller than at 800 px.
const MAX_INFERENCE_WIDTH = 640;

let inferenceCanvas: HTMLCanvasElement | null = null;

/** Size a camera frame is scaled to before it is analysed (at most 640 px wide, same shape). */
export function inferenceSize(video: HTMLVideoElement): { width: number; height: number } {
  if (!video.videoWidth || video.videoWidth <= MAX_INFERENCE_WIDTH) {
    return { width: video.videoWidth || MAX_INFERENCE_WIDTH, height: video.videoHeight || Math.round(MAX_INFERENCE_WIDTH * 0.5625) };
  }
  return { width: MAX_INFERENCE_WIDTH, height: Math.round(video.videoHeight * (MAX_INFERENCE_WIDTH / video.videoWidth)) };
}

export function prepareInferenceFrame(video: HTMLVideoElement): HTMLVideoElement | HTMLCanvasElement {
  if (!video.videoWidth || video.videoWidth <= MAX_INFERENCE_WIDTH) {
    return video;
  }

  const scale = MAX_INFERENCE_WIDTH / video.videoWidth;
  const width = MAX_INFERENCE_WIDTH;
  const height = Math.round(video.videoHeight * scale);

  if (!inferenceCanvas) {
    inferenceCanvas = document.createElement('canvas');
  }

  if (inferenceCanvas.width !== width || inferenceCanvas.height !== height) {
    inferenceCanvas.width = width;
    inferenceCanvas.height = height;
  }

  const context = inferenceCanvas.getContext('2d');
  if (!context) {
    throw new Error('Unable to prepare a camera frame for vision tracking');
  }

  context.drawImage(video, 0, 0, width, height);
  return inferenceCanvas;
}

export function mapVideoPointToCanvas(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  x: number,
  y: number
): { x: number; y: number } {
  const videoAspect = video.videoWidth / video.videoHeight;
  const canvasAspect = canvas.width / canvas.height;

  if (videoAspect > canvasAspect) {
    const visibleWidth = canvasAspect / videoAspect;
    return {
      x: (x - (1 - visibleWidth) / 2) / visibleWidth * canvas.width,
      y: y * canvas.height,
    };
  }

  const visibleHeight = videoAspect / canvasAspect;
  return {
    x: x * canvas.width,
    y: (y - (1 - visibleHeight) / 2) / visibleHeight * canvas.height,
  };
}
