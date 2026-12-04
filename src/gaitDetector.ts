export type CameraViewType =
  | "SAGITTAL (SIDE)"
  | "POSTERIOR LOWER"
  | "ANTERIOR LOWER"
  | "POSTERIOR PELVIS"
  | "LOWER LIMB (MOTION)"
  | "UNKNOWN";

export type GaitEventType = "IC" | "MS" | "TO";
export type GaitSide = "L" | "R";

export interface GaitEvent {
  id: string;
  time: number;
  type: GaitEventType;
  side: GaitSide;
  manual?: boolean;
}

export interface ViewSegment {
  startTime: number;
  endTime: number;
  view: CameraViewType;
}

export interface LocalGaitMetrics {
  gaitType: "WALK" | "RUN";
  cadenceSpm: number;
  contactTimeMs: number | null;
  flightOrDoubleSupportMs: number | null;
  dutyFactorPct: number | null;
}

export interface GaitAnalysisResult {
  events: GaitEvent[];
  segments: ViewSegment[];
}

interface FrameSample {
  time: number;
  poseValid: boolean;
  viewGuess: CameraViewType;
  sceneCut: boolean;
  lFootY: number | null;
  rFootY: number | null;
  lFootX: number | null;
  rFootX: number | null;
  hipX: number | null;
  hipY: number | null;
  motionL: number;
  motionR: number;
}

let cachedLandmarker: any = null;
let monotonicTimestampMs = 0;

async function getPoseLandmarker() {
  if (cachedLandmarker) return cachedLandmarker;
  const { FilesetResolver, PoseLandmarker } = await import("@mediapipe/tasks-vision");
  const vision = await FilesetResolver.forVisionTasks("/mediapipe-wasm");

  try {
    cachedLandmarker = await PoseLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: "/models/pose_landmarker_lite.task",
        delegate: "GPU",
      },
      runningMode: "VIDEO",
      numPoses: 1,
      minPoseDetectionConfidence: 0.4,
      minPosePresenceConfidence: 0.4,
      minTrackingConfidence: 0.4,
    });
  } catch {
    cachedLandmarker = await PoseLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: "/models/pose_landmarker_lite.task",
        delegate: "CPU",
      },
      runningMode: "VIDEO",
      numPoses: 1,
      minPoseDetectionConfidence: 0.4,
      minPosePresenceConfidence: 0.4,
      minTrackingConfidence: 0.4,
    });
  }
  return cachedLandmarker;
}

function seekVideo(video: HTMLVideoElement, time: number): Promise<void> {
  if (Math.abs(video.currentTime - time) < 0.001) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      video.removeEventListener("seeked", onSeeked);
      resolve();
    }, 400);
    const onSeeked = () => {
      clearTimeout(timer);
      video.removeEventListener("seeked", onSeeked);
      resolve();
    };
    video.addEventListener("seeked", onSeeked, { once: true });
    video.currentTime = time;
  });
}

function smoothSeries(values: (number | null)[], radius = 2): (number | null)[] {
  return values.map((v, idx) => {
    if (v === null) return null;
    let sum = 0;
    let count = 0;
    for (let k = Math.max(0, idx - radius); k <= Math.min(values.length - 1, idx + radius); k++) {
      const val = values[k];
      if (val !== null) {
        sum += val;
        count++;
      }
    }
    return count > 0 ? sum / count : v;
  });
}

function classifyPoseFrame(lm: any[]): CameraViewType {
  const vis = (i: number) => (lm[i]?.visibility ?? 0);
  const shoulderVis = (vis(11) + vis(12)) / 2;
  const hipVis = (vis(23) + vis(24)) / 2;
  const ankleVis = Math.max(vis(27), vis(28));
  const footVis = Math.max(vis(29), vis(30), vis(31), vis(32));

  if (ankleVis < 0.35 && footVis < 0.35) {
    if (hipVis > 0.45 || shoulderVis > 0.45) return "POSTERIOR PELVIS";
    return "LOWER LIMB (MOTION)";
  }

  const hipWidth = Math.abs((lm[23]?.x ?? 0) - (lm[24]?.x ?? 0));
  const shoulderWidth = Math.abs((lm[11]?.x ?? 0) - (lm[12]?.x ?? 0));
  const kneeToAnkleH = Math.abs(((lm[25]?.y ?? 0) + (lm[26]?.y ?? 0)) / 2 - ((lm[27]?.y ?? 0) + (lm[28]?.y ?? 0)) / 2);

  if (hipVis > 0.4 && kneeToAnkleH > 0.05 && hipWidth < kneeToAnkleH * 0.38 && shoulderWidth < kneeToAnkleH * 0.55) {
    return "SAGITTAL (SIDE)";
  }

  // Coronal anterior vs posterior heuristic using unmirrored L/R ankle x ordering
  const lAnkleX = lm[27]?.x ?? 0.5;
  const rAnkleX = lm[28]?.x ?? 0.5;
  if (lAnkleX > rAnkleX + 0.02) {
    return "ANTERIOR LOWER";
  }
  return "POSTERIOR LOWER";
}

function extractSegmentEvents(samples: FrameSample[], view: CameraViewType): GaitEvent[] {
  const events: GaitEvent[] = [];
  if (samples.length < 6) return events;

  const minGapSec = 0.28;
  const addEvent = (time: number, type: GaitEventType, side: GaitSide) => {
    const tooClose = events.some((e) => e.type === type && e.side === side && Math.abs(e.time - time) < minGapSec);
    if (!tooClose) {
      events.push({
        id: `${type}_${side}_${time.toFixed(3)}_${Math.random().toString(36).slice(2, 6)}`,
        time,
        type,
        side,
      });
    }
  };

  if (view === "LOWER LIMB (MOTION)") {
    // Fallback for tight knees-down crops: track lower-third motion plateaus per side
    (["L", "R"] as GaitSide[]).forEach((side) => {
      const series = smoothSeries(samples.map((s) => (side === "L" ? s.motionL : s.motionR)), 2) as number[];
      const maxM = Math.max(...series, 1);
      const lowThresh = maxM * 0.32;
      let inStance = false;
      let stanceStartIdx = 0;

      for (let i = 1; i < series.length - 1; i++) {
        if (!inStance && series[i] < lowThresh && series[i - 1] >= lowThresh) {
          inStance = true;
          stanceStartIdx = i;
          addEvent(samples[i].time, "IC", side);
        } else if (inStance && series[i] > lowThresh * 1.35) {
          inStance = false;
          const midIdx = Math.round((stanceStartIdx + i) / 2);
          addEvent(samples[midIdx].time, "MS", side);
          addEvent(samples[i].time, "TO", side);
        }
      }
    });
    return events;
  }

  if (view === "POSTERIOR PELVIS") {
    // Pelvis/COM vertical nadir gives cadence & step timing (foot-off not directly visible)
    const hipY = smoothSeries(samples.map((s) => s.hipY), 2);
    let sideToggle: GaitSide = "L";
    for (let i = 2; i < hipY.length - 2; i++) {
      const curr = hipY[i];
      const prev = hipY[i - 1];
      const next = hipY[i + 1];
      if (curr !== null && prev !== null && next !== null && curr >= prev && curr > next) {
        addEvent(samples[i].time, "MS", sideToggle);
        sideToggle = sideToggle === "L" ? "R" : "L";
      }
    }
    return events;
  }

  // Sagittal or Coronal Lower (Posterior/Anterior) with Pose landmarks
  (["L", "R"] as GaitSide[]).forEach((side) => {
    const footY = smoothSeries(samples.map((s) => (side === "L" ? s.lFootY : s.rFootY)), 2);
    const footX = smoothSeries(samples.map((s) => (side === "L" ? s.lFootX : s.rFootX)), 2);
    const hipX = smoothSeries(samples.map((s) => s.hipX), 2);

    const validY = footY.filter((v): v is number => v !== null);
    if (validY.length < 6) return;
    const minY = Math.min(...validY);
    const maxY = Math.max(...validY);
    const rangeY = maxY - minY;
    if (rangeY < 0.015) return;

    // Ground threshold: lowest 28% of vertical foot travel (higher Y = lower in image)
    const groundY = maxY - rangeY * 0.28;
    let inStance = false;
    let stanceStart = 0;

    for (let i = 1; i < footY.length - 1; i++) {
      const y = footY[i];
      const prevY = footY[i - 1];
      if (y === null || prevY === null) continue;

      if (!inStance && y >= groundY && prevY < groundY) {
        inStance = true;
        stanceStart = i;
        addEvent(samples[i].time, "IC", side);
      } else if (inStance && y < groundY - rangeY * 0.08) {
        inStance = false;
        const stanceEnd = i;
        let msIdx = Math.round((stanceStart + stanceEnd) / 2);

        // In sagittal view, refine Midstance to frame where foot passes beneath hip
        if (view === "SAGITTAL (SIDE)") {
          let bestDist = Infinity;
          for (let j = stanceStart; j <= stanceEnd; j++) {
            if (footX[j] !== null && hipX[j] !== null) {
              const d = Math.abs((footX[j] as number) - (hipX[j] as number));
              if (d < bestDist) {
                bestDist = d;
                msIdx = j;
              }
            }
          }
        }
        addEvent(samples[msIdx].time, "MS", side);
        addEvent(samples[stanceEnd].time, "TO", side);
      }
    }
  });

  return events;
}

export async function analyseGaitVideo(
  videoUrl: string,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal,
  centerTime?: number
): Promise<GaitAnalysisResult> {
  const landmarker = await getPoseLandmarker();

  const video = document.createElement("video");
  video.src = videoUrl;
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";

  await new Promise<void>((resolve, reject) => {
    video.onloadedmetadata = () => resolve();
    video.onerror = () => reject(new Error("Could not decode video for gait analysis."));
  });

  const duration = video.duration;
  if (!duration || !isFinite(duration) || duration <= 0.2) {
    return { events: [], segments: [] };
  }

  const canvas = document.createElement("canvas");
  canvas.width = 224;
  canvas.height = 126;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return { events: [], segments: [] };

  // Scan an 8-second window around the current scrubber position (max 120 frames @ 15 fps)
  const windowHalf = 4.0;
  const anchor = centerTime !== undefined && isFinite(centerTime) ? centerTime : 0;
  const startT = duration <= 8.5 ? 0 : Math.max(0, Math.min(duration - 8.0, anchor - windowHalf));
  const endT = duration <= 8.5 ? duration - 0.01 : Math.min(duration - 0.01, startT + 8.0);
  const span = Math.max(0.2, endT - startT);

  const stepSec = Math.max(1 / 15, span / 120);
  const totalSteps = Math.max(1, Math.floor(span / stepSec));
  const samples: FrameSample[] = [];
  let prevPixels: Uint8ClampedArray | null = null;
  const scanStartMs = performance.now();

  for (let i = 0; i <= totalSteps; i++) {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    // Hard 4.5s wall-clock cap so detection never exceeds 5 seconds
    if (i > 12 && performance.now() - scanStartMs > 4500) {
      break;
    }

    const t = Math.min(endT, startT + i * stepSec);
    await seekVideo(video, t);
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    // Lightweight scene-cut + lower-third left/right motion calculation
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let globalDiff = 0;
    let motionL = 0;
    let motionR = 0;
    let countGlobal = 0;
    let countLower = 0;

    if (prevPixels) {
      const lowerStartY = Math.floor(canvas.height * 0.62);
      const midX = canvas.width / 2;
      for (let y = 0; y < canvas.height; y += 4) {
        for (let x = 0; x < canvas.width; x += 4) {
          const idx = (y * canvas.width + x) * 4;
          const diff =
            Math.abs(imgData[idx] - prevPixels[idx]) +
            Math.abs(imgData[idx + 1] - prevPixels[idx + 1]) +
            Math.abs(imgData[idx + 2] - prevPixels[idx + 2]);
          globalDiff += diff;
          countGlobal++;
          if (y >= lowerStartY) {
            if (x < midX) motionL += diff;
            else motionR += diff;
            countLower++;
          }
        }
      }
    }
    prevPixels = new Uint8ClampedArray(imgData);

    const avgGlobalDiff = countGlobal > 0 ? globalDiff / countGlobal : 0;
    const sceneCut = i > 2 && avgGlobalDiff > 95;

    monotonicTimestampMs += 33;
    const result = landmarker.detectForVideo(canvas, monotonicTimestampMs);
    const lm = result?.landmarks?.[0];

    let poseValid = false;
    let viewGuess: CameraViewType = "LOWER LIMB (MOTION)";
    let lFootY: number | null = null;
    let rFootY: number | null = null;
    let lFootX: number | null = null;
    let rFootX: number | null = null;
    let hipX: number | null = null;
    let hipY: number | null = null;

    if (lm && lm.length >= 33) {
      poseValid = true;
      viewGuess = classifyPoseFrame(lm);

      const lBest = (lm[29]?.visibility ?? 0) > (lm[31]?.visibility ?? 0) ? lm[29] : lm[31];
      const rBest = (lm[30]?.visibility ?? 0) > (lm[32]?.visibility ?? 0) ? lm[30] : lm[32];

      if ((lBest?.visibility ?? 0) > 0.35) {
        lFootY = lBest.y;
        lFootX = lBest.x;
      } else if ((lm[27]?.visibility ?? 0) > 0.35) {
        lFootY = lm[27].y;
        lFootX = lm[27].x;
      }

      if ((rBest?.visibility ?? 0) > 0.35) {
        rFootY = rBest.y;
        rFootX = rBest.x;
      } else if ((lm[28]?.visibility ?? 0) > 0.35) {
        rFootY = lm[28].y;
        rFootX = lm[28].x;
      }

      if ((lm[23]?.visibility ?? 0) > 0.35 || (lm[24]?.visibility ?? 0) > 0.35) {
        hipX = ((lm[23]?.x ?? 0.5) + (lm[24]?.x ?? 0.5)) / 2;
        hipY = ((lm[23]?.y ?? 0.5) + (lm[24]?.y ?? 0.5)) / 2;
      }
    }

    samples.push({
      time: t,
      poseValid,
      viewGuess,
      sceneCut,
      lFootY,
      rFootY,
      lFootX,
      rFootX,
      hipX,
      hipY,
      motionL: countLower > 0 ? motionL / (countLower / 2) : 0,
      motionR: countLower > 0 ? motionR / (countLower / 2) : 0,
    });

    if (onProgress && (i % 5 === 0 || i === totalSteps)) {
      onProgress(Math.round((i / totalSteps) * 100));
    }
  }

  // Split into camera segments on scene cuts or 1.5s windows
  const rawChunks: FrameSample[][] = [];
  let currentChunk: FrameSample[] = [];
  for (const s of samples) {
    if (s.sceneCut && currentChunk.length >= 6) {
      rawChunks.push(currentChunk);
      currentChunk = [s];
    } else {
      currentChunk.push(s);
    }
  }
  if (currentChunk.length > 0) rawChunks.push(currentChunk);

  const segments: ViewSegment[] = [];
  const allEvents: GaitEvent[] = [];

  for (const chunk of rawChunks) {
    const counts = new Map<CameraViewType, number>();
    for (const s of chunk) {
      counts.set(s.viewGuess, (counts.get(s.viewGuess) ?? 0) + 1);
    }
    let dominantView: CameraViewType = "UNKNOWN";
    let maxC = -1;
    for (const [k, v] of counts.entries()) {
      if (v > maxC) {
        maxC = v;
        dominantView = k;
      }
    }

    segments.push({
      startTime: chunk[0].time,
      endTime: chunk[chunk.length - 1].time,
      view: dominantView,
    });

    allEvents.push(...extractSegmentEvents(chunk, dominantView));
  }

  allEvents.sort((a, b) => a.time - b.time);
  return { events: allEvents, segments };
}

export function getViewAtTime(segments: ViewSegment[], currentTime: number): CameraViewType {
  if (!segments.length) return "UNKNOWN";
  const match = segments.find((s) => currentTime >= s.startTime - 0.1 && currentTime <= s.endTime + 0.1);
  return match ? match.view : segments[segments.length - 1].view;
}

export function computeLocalMetrics(events: GaitEvent[], currentTime: number): LocalGaitMetrics | null {
  if (events.length < 2) return null;

  // Rolling +/- 2.5s window around scrubber so walk-to-run transitions stay separated
  const windowEvents = events.filter((e) => Math.abs(e.time - currentTime) <= 2.5);
  const icEvents = windowEvents.filter((e) => e.type === "IC");
  const fallbackMs = windowEvents.filter((e) => e.type === "MS");
  const stepEvents = icEvents.length >= 2 ? icEvents : fallbackMs;

  if (stepEvents.length < 2) return null;

  const stepIntervals: number[] = [];
  for (let i = 1; i < stepEvents.length; i++) {
    const dt = stepEvents[i].time - stepEvents[i - 1].time;
    if (dt > 0.18 && dt < 1.2) stepIntervals.push(dt);
  }
  if (!stepIntervals.length) return null;

  const meanStepSec = stepIntervals.reduce((a, b) => a + b, 0) / stepIntervals.length;
  const cadenceSpm = Math.round(60 / meanStepSec);

  // Pair IC -> subsequent same-side TO for Ground Contact Time
  const contactDurations: number[] = [];
  for (const ic of icEvents) {
    const nextTo = windowEvents.find(
      (e) => e.type === "TO" && e.side === ic.side && e.time > ic.time + 0.08 && e.time < ic.time + 1.1
    );
    if (nextTo) {
      contactDurations.push(nextTo.time - ic.time);
    }
  }

  if (!contactDurations.length) {
    return {
      gaitType: cadenceSpm >= 145 ? "RUN" : "WALK",
      cadenceSpm,
      contactTimeMs: null,
      flightOrDoubleSupportMs: null,
      dutyFactorPct: null,
    };
  }

  const meanContactSec = contactDurations.reduce((a, b) => a + b, 0) / contactDurations.length;
  const strideSec = meanStepSec * 2;
  const dutyFactorPct = Math.round((meanContactSec / strideSec) * 100);
  const isRun = dutyFactorPct < 50;
  const flightOrDoubleSupportMs = Math.round(Math.abs(meanStepSec - meanContactSec) * 1000);

  return {
    gaitType: isRun ? "RUN" : "WALK",
    cadenceSpm,
    contactTimeMs: Math.round(meanContactSec * 1000),
    flightOrDoubleSupportMs,
    dutyFactorPct,
  };
}
