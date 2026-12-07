import React, { useState, useRef, useEffect, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { check as checkUpdate } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { 
  Camera, 
  Compass, 
  Square, 
  Play, 
  Pause, 
  Folder, 
  Columns, 
  Type, 
  MoveUpRight, 
  Minus, 
  PenTool, 
  Trash2, 
  Edit2, 
  Check, 
  VideoOff, 
  RefreshCw, 
  Mail, 
  Undo2,
  Settings,
  UploadCloud,
  FolderOpen,
  X,
  Camera as SnapshotIcon,
  Download,
  ExternalLink,
  Grid,
  Activity,
  Scissors
} from "lucide-react";
import {
  analyseGaitVideo,
  computeLocalMetrics,
  getViewAtTime,
  type GaitAnalysisResult,
  type GaitEventType,
} from "./gaitDetector";

type PrimaryMode = "capture" | "analysis";
type Tool = "angle" | "line" | "arrow" | "freehand" | "text";

interface Point {
  x: number;
  y: number;
}

interface Annotation {
  id: string;
  type: Tool;
  points: Point[];
  text?: string;
  angleValue?: number;
}

interface SavedRecording {
  id: string;
  name: string;
  url: string;
  blob?: Blob;
  diskPath?: string;
  timestamp: Date;
}

const PEAK_GREEN = "#009456";
const DB_NAME = "PeakPodiatryGaitDB";
const STORE_NAME = "recordings";

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function persistRecording(id: string, name: string, blob: Blob, diskPath: string, timestamp: Date) {
  const db = await openDB();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    store.put({ id, name, blob, diskPath, timestamp: timestamp.toISOString() });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function fetchPersistedRecordings(): Promise<SavedRecording[]> {
  const db = await openDB();
  return new Promise<SavedRecording[]>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const request = store.getAll();
    request.onsuccess = () => {
      const records = request.result.map((item: any) => ({
        id: item.id,
        name: item.name,
        blob: item.blob,
        diskPath: item.diskPath,
        url: URL.createObjectURL(item.blob),
        timestamp: new Date(item.timestamp),
      }));
      resolve(records.reverse());
    };
    request.onerror = () => reject(request.error);
  });
}

async function deletePersistedRecording(id: string) {
  const db = await openDB();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result as string;
      const base64 = result.includes(",") ? result.split(",")[1] : result;
      resolve(base64);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export default function App() {
  const [primaryMode, setPrimaryMode] = useState<PrimaryMode>("capture");
  const [activeTool, setActiveTool] = useState<Tool>("angle");
  const [showPlumbGrid, setShowPlumbGrid] = useState(false);
  
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [namingPrefix, setNamingPrefix] = useState("Gait");
  const namingPrefixRef = useRef("Gait");
  useEffect(() => {
    namingPrefixRef.current = namingPrefix;
  }, [namingPrefix]);
  const [preferredFrameRate, setPreferredFrameRate] = useState("60");
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  
  const [videoStoragePath, setVideoStoragePath] = useState("C:\\Users\\Public\\Videos\\GaitVideos");
  const [stillsStoragePath, setStillsStoragePath] = useState("C:\\Users\\Public\\Pictures\\GaitStills");
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [recordings, setRecordings] = useState<SavedRecording[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [librarySearch, setLibrarySearch] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  const [availableDevices, setAvailableDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("");
  const [isRecording, setIsRecording] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraErrorMsg, setCameraErrorMsg] = useState<string | null>(null);

  const [activeClipA, setActiveClipA] = useState<string | null>(null);
  const [activeClipB, setActiveClipB] = useState<string | null>(null);
  const [activeClipName, setActiveClipName] = useState<string>("Trial_01");
  const [isRenamingActive, setIsRenamingActive] = useState(false);
  const [dualMode, setDualMode] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1.0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [syncOffset, setSyncOffset] = useState(0);
  const [gaitResultsByUrl, setGaitResultsByUrl] = useState<Record<string, GaitAnalysisResult>>({});
  const [isAnalysingGait, setIsAnalysingGait] = useState(false);
  const [gaitProgress, setGaitProgress] = useState(0);
  const [selectedGaitEventId, setSelectedGaitEventId] = useState<string | null>(null);
  const [trimModeOpen, setTrimModeOpen] = useState(false);
  const [trimIn, setTrimIn] = useState<number | null>(null);
  const [trimOut, setTrimOut] = useState<number | null>(null);
  const [isTrimming, setIsTrimming] = useState(false);
  const [trimProgress, setTrimProgress] = useState(0);
  const gaitAbortRef = useRef<AbortController | null>(null);

  // Background Auto-Update on Application Startup
  useEffect(() => {
    const runSilentUpdate = async () => {
      try {
        const update = await checkUpdate();
        if (update?.available) {
          showToast(`Updating to v${update.version}...`);
          await update.downloadAndInstall();
          await relaunch();
        }
      } catch (err) {
        // Log in background; avoid disrupting active clinical workflow
        console.warn("Silent background update check:", err);
      }
    };
    runSilentUpdate();
  }, []);

  const [annotationsA, setAnnotationsA] = useState<Annotation[]>([]);
  const [annotationsB, setAnnotationsB] = useState<Annotation[]>([]);
  const [currentPointsA, setCurrentPointsA] = useState<Point[]>([]);
  const [currentPointsB, setCurrentPointsB] = useState<Point[]>([]);
  const [mousePosA, setMousePosA] = useState<Point | null>(null);
  const [mousePosB, setMousePosB] = useState<Point | null>(null);
  const [isMouseDownA, setIsMouseDownA] = useState(false);
  const [isMouseDownB, setIsMouseDownB] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoLiveRef = useRef<HTMLVideoElement | null>(null);
  const videoARef = useRef<HTMLVideoElement | null>(null);
  const videoBRef = useRef<HTMLVideoElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  
  const canvasARef = useRef<HTMLCanvasElement | null>(null);
  const containerARef = useRef<HTMLDivElement | null>(null);
  const canvasBRef = useRef<HTMLCanvasElement | null>(null);
  const containerBRef = useRef<HTMLDivElement | null>(null);

  const isSeekingRef = useRef(false);
  const pendingSeekRef = useRef<number | null>(null);
  const lastSavedStillPathRef = useRef<string | null>(null);
  const sessionStillsRef = useRef<Record<string, string[]>>({});

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 5000);
  };

  const handleOpenFolder = async (folder: string) => {
    try {
      await invoke("open_in_explorer", { folderPath: folder });
      showToast(`Opened ${folder} in File Explorer`);
    } catch (err: any) {
      alert(`Could not launch File Explorer: ${err}`);
    }
  };

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    try {
      const update = await checkUpdate();
      if (update?.available) {
        showToast(`Downloading update v${update.version}...`);
        await update.downloadAndInstall();
        showToast("Update installed successfully. Relaunching application...");
        await relaunch();
      } else {
        showToast("Application is on the latest version.");
      }
    } catch (err: any) {
      showToast(`Update check failed: ${err}`);
    } finally {
      setCheckingUpdate(false);
    }
  };

  useEffect(() => {
    fetchPersistedRecordings().then((saved) => {
      setRecordings(saved);
      if (saved.length > 0) {
        setActiveClipA(saved[0].url);
        setActiveClipName(saved[0].name);
      }
    });
  }, []);

  const syncCanvasDimensions = useCallback(() => {
    if (canvasARef.current && containerARef.current) {
      canvasARef.current.width = containerARef.current.clientWidth;
      canvasARef.current.height = containerARef.current.clientHeight;
    }
    if (canvasBRef.current && containerBRef.current) {
      canvasBRef.current.width = containerBRef.current.clientWidth;
      canvasBRef.current.height = containerBRef.current.clientHeight;
    }
  }, []);

  useEffect(() => {
    syncCanvasDimensions();
    window.addEventListener("resize", syncCanvasDimensions);
    return () => window.removeEventListener("resize", syncCanvasDimensions);
  }, [syncCanvasDimensions, primaryMode, dualMode]);

  useEffect(() => {
    navigator.mediaDevices.enumerateDevices().then((devices) => {
      const videoInputs = devices.filter((d) => d.kind === "videoinput");
      setAvailableDevices(videoInputs);
      if (videoInputs.length > 0 && !selectedDeviceId) {
        setSelectedDeviceId(videoInputs[0].deviceId);
      }
    });
  }, [selectedDeviceId, preferredFrameRate]);

  const startCamera = useCallback(async () => {
    setCameraErrorMsg(null);
    try {
      if (videoLiveRef.current && videoLiveRef.current.srcObject) {
        (videoLiveRef.current.srcObject as MediaStream).getTracks().forEach((t) => t.stop());
      }

      const targetFps = parseInt(preferredFrameRate, 10) || 60;
      const videoConstraints: MediaTrackConstraints = {
        width: { ideal: 1920, min: 1280 },
        height: { ideal: 1080, min: 720 },
        frameRate: { ideal: targetFps, max: 120 },
      };
      if (selectedDeviceId) {
        videoConstraints.deviceId = { exact: selectedDeviceId };
      }
      const constraints: MediaStreamConstraints = {
        video: videoConstraints,
        audio: false,
      };

      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      if (videoLiveRef.current) {
        videoLiveRef.current.srcObject = stream;
        await videoLiveRef.current.play();
      }
      setCameraActive(true);
    } catch {
      setCameraActive(false);
      setCameraErrorMsg("No camera detected. Connect capture card/webcam and select from settings.");
    }
  }, [selectedDeviceId]);

  useEffect(() => {
    if (primaryMode === "capture") {
      startCamera();
    }
  }, [primaryMode, startCamera]);

  const handleUndo = useCallback(() => {
    setAnnotationsA((prev) => prev.slice(0, -1));
    setAnnotationsB((prev) => prev.slice(0, -1));
    setCurrentPointsA([]);
    setCurrentPointsB([]);
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLTextAreaElement ||
        (e.target instanceof HTMLInputElement && e.target.type !== "range")
      ) {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        handleUndo();
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        if (primaryMode === "capture") {
          toggleRecording();
        } else {
          togglePlayback();
        }
      } else if (e.code === "ArrowLeft") {
        e.preventDefault();
        stepFrames(e.shiftKey ? -10 : -1);
      } else if (e.code === "ArrowRight") {
        e.preventDefault();
        stepFrames(e.shiftKey ? 10 : 1);
      } else if (primaryMode === "analysis" && activeClipA && (e.key.toLowerCase() === "i" || e.key.toLowerCase() === "m" || e.key.toLowerCase() === "t")) {
        e.preventDefault();
        const map: Record<string, GaitEventType> = { i: "IC", m: "MS", t: "TO" };
        addManualGaitMarker(map[e.key.toLowerCase()]);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [primaryMode, isRecording, isPlaying, currentTime, playbackRate, dualMode, syncOffset, activeClipA, handleUndo]);

  const toggleRecording = () => {
    if (!isRecording) {
      if (!videoLiveRef.current || !videoLiveRef.current.srcObject) return;
      const stream = videoLiveRef.current.srcObject as MediaStream;
      recordedChunksRef.current = [];
      
      const mime = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp8", "video/webm"].find((m) =>
        MediaRecorder.isTypeSupported(m)
      ) || "";

      const recorderOptions: MediaRecorderOptions = {
        videoBitsPerSecond: 14_000_000,
      };
      if (mime) recorderOptions.mimeType = mime;
      const recorder = new MediaRecorder(stream, recorderOptions);

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) recordedChunksRef.current.push(e.data);
      };

      recorder.onstop = async () => {
        const ext = mime.includes("mp4") ? "mp4" : "webm";
        const blob = new Blob(recordedChunksRef.current, { type: mime || "video/mp4" });
        const url = URL.createObjectURL(blob);
        const now = new Date();
        const dateStr = now.toISOString().split("T")[0];
        const timeStr = now.toTimeString().split(" ")[0].replace(/:/g, "-");
        const safePrefix = (namingPrefixRef.current.trim() || "Gait").replace(/[\\/:*?"<>|]/g, "_");
        const filename = `${safePrefix}_${dateStr}_${timeStr}.${ext}`;
        const newId = Date.now().toString();

        let diskSaved = false;
        try {
          const b64 = await blobToBase64(blob);
          await invoke("save_file_to_disk", {
            base64Data: b64,
            targetDir: videoStoragePath,
            filename: filename,
          });
          diskSaved = true;
        } catch (err) {
          console.error("Save to disk failed:", err);
          const dl = document.createElement("a");
          dl.href = url;
          dl.download = filename;
          dl.click();
        }

        const fullDiskPath = `${videoStoragePath}\\${filename}`;
        await persistRecording(newId, filename.replace(/\.[^/.]+$/, ""), blob, fullDiskPath, now);

        const newRec: SavedRecording = {
          id: newId,
          name: filename.replace(/\.[^/.]+$/, ""),
          url,
          blob,
          diskPath: fullDiskPath,
          timestamp: now,
        };

        setRecordings((prev) => [newRec, ...prev]);
        setActiveClipA(url);
        setActiveClipName(newRec.name);
        
        // Always reset to single-screen view on new capture completion
        setDualMode(false);
        setPrimaryMode("analysis");
        setAnnotationsA([]);
        setAnnotationsB([]);

        showToast(diskSaved ? `Saved directly to ${fullDiskPath}` : `Saved ${filename} to Downloads`);
      };

      recorder.start();
      mediaRecorderRef.current = recorder;
      setIsRecording(true);
    } else {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        mediaRecorderRef.current.stop();
      }
      setIsRecording(false);
    }
  };

  const handleImportVideo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const url = URL.createObjectURL(file);
    const cleanName = file.name.replace(/\.[^/.]+$/, "");
    const newId = Date.now().toString();
    const now = new Date();

    await persistRecording(newId, cleanName, file, "Imported", now);

    const newRec: SavedRecording = {
      id: newId,
      name: cleanName,
      url,
      blob: file,
      timestamp: now,
    };

    setRecordings((prev) => [newRec, ...prev]);
    setActiveClipA(url);
    setActiveClipName(cleanName);
    setDualMode(false);
    setPrimaryMode("analysis");
    setAnnotationsA([]);
    setAnnotationsB([]);
    
    if (videoARef.current) videoARef.current.load();
    setTimeout(syncCanvasDimensions, 100);
    showToast(`Loaded ${cleanName}`);
  };

  const handleDeleteRecording = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    await deletePersistedRecording(id);
    setRecordings((prev) => prev.filter((r) => r.id !== id));
    if (activeClipA && recordings.find((r) => r.id === id)?.url === activeClipA) {
      setActiveClipA(null);
    }
    if (activeClipB && recordings.find((r) => r.id === id)?.url === activeClipB) {
      setActiveClipB(null);
      setDualMode(false);
    }
    showToast("Recording removed from library");
  };

  const stepFrames = (frames: number) => {
    if (primaryMode !== "analysis") return;
    if (videoARef.current) {
      videoARef.current.pause();
      setIsPlaying(false);
      const delta = frames * (1 / 60);
      const targetTime = Math.max(0, Math.min(videoARef.current.duration || 1, videoARef.current.currentTime + delta));
      videoARef.current.currentTime = targetTime;
      setCurrentTime(targetTime);

      if (dualMode && videoBRef.current) {
        videoBRef.current.currentTime = Math.max(0, targetTime + syncOffset);
      }
    }
  };

  const handleScrubberChange = (val: number) => {
    setCurrentTime(val);
    pendingSeekRef.current = val;

    if (isSeekingRef.current) return;
    isSeekingRef.current = true;

    const flushSeek = () => {
      const target = pendingSeekRef.current;
      const vA = videoARef.current;
      if (target !== null && vA) {
        if (!vA.seeking) {
          pendingSeekRef.current = null;
          vA.currentTime = target;
          const vB = videoBRef.current;
          if (dualMode && vB && !vB.seeking) {
            vB.currentTime = Math.max(0, target + syncOffset);
          }
        }
      }
      if (pendingSeekRef.current !== null) {
        requestAnimationFrame(flushSeek);
      } else {
        isSeekingRef.current = false;
      }
    };

    requestAnimationFrame(flushSeek);
  };

  const togglePlayback = () => {
    if (!videoARef.current) return;
    if (isPlaying) {
      videoARef.current.pause();
      if (videoBRef.current) videoBRef.current.pause();
      setIsPlaying(false);
    } else {
      videoARef.current.playbackRate = playbackRate;
      videoARef.current.play().catch(() => {});
      if (dualMode && videoBRef.current) {
        videoBRef.current.playbackRate = playbackRate;
        videoBRef.current.play().catch(() => {});
      }
      setIsPlaying(true);
    }
  };

  const handleSpeedChange = (rate: number) => {
    setPlaybackRate(rate);
    if (videoARef.current) videoARef.current.playbackRate = rate;
    if (videoBRef.current) videoBRef.current.playbackRate = rate;
  };

  const exportSnapshot = async () => {
    if (!videoARef.current || !canvasARef.current) return;

    const vidA = videoARef.current;
    const canA = canvasARef.current;

    const exportCanvas = document.createElement("canvas");
    const ctx = exportCanvas.getContext("2d");
    if (!ctx) return;

    if (dualMode && videoBRef.current && canvasBRef.current) {
      const vidB = videoBRef.current;
      const canB = canvasBRef.current;

      const singleW = vidA.videoWidth || canA.width;
      const singleH = vidA.videoHeight || canA.height;

      exportCanvas.width = singleW * 2;
      exportCanvas.height = singleH;

      ctx.drawImage(vidA, 0, 0, singleW, singleH);
      ctx.drawImage(canA, 0, 0, singleW, singleH);

      ctx.drawImage(vidB, singleW, 0, singleW, singleH);
      ctx.drawImage(canB, singleW, 0, singleW, singleH);

      ctx.strokeStyle = "#444444";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(singleW, 0);
      ctx.lineTo(singleW, singleH);
      ctx.stroke();
    } else {
      exportCanvas.width = vidA.videoWidth || canA.width;
      exportCanvas.height = vidA.videoHeight || canA.height;
      ctx.drawImage(vidA, 0, 0, exportCanvas.width, exportCanvas.height);
      ctx.drawImage(canA, 0, 0, exportCanvas.width, exportCanvas.height);
    }

    const dataUrl = exportCanvas.toDataURL("image/png");
    const b64 = dataUrl.split(",")[1];
    const filename = `${activeClipName}_Still_${currentTime.toFixed(2)}s.png`;

    try {
      const savedPath = await invoke<string>("save_file_to_disk", {
        base64Data: b64,
        targetDir: stillsStoragePath,
        filename: filename,
      });
      lastSavedStillPathRef.current = savedPath;
      if (activeClipA) {
        const prevList = sessionStillsRef.current[activeClipA] || [];
        if (!prevList.includes(savedPath)) {
          sessionStillsRef.current[activeClipA] = [...prevList, savedPath];
        }
      }
      showToast(`Still saved directly to ${savedPath}`);
      return savedPath;
    } catch (err) {
      console.error(err);
      const a = document.createElement("a");
      a.href = dataUrl;
      a.download = filename;
      a.click();
      showToast(`Still downloaded to Downloads`);
      return null;
    }
  };

  const setupCanvasInteraction = (
    canvasRefTarget: React.RefObject<HTMLCanvasElement | null>,
    isScreenA: boolean
  ) => {
    const setAnnotationsTarget = isScreenA ? setAnnotationsA : setAnnotationsB;
    const currentPointsTarget = isScreenA ? currentPointsA : currentPointsB;
    const setCurrentPointsTarget = isScreenA ? setCurrentPointsA : setCurrentPointsB;
    const setIsMouseDownTarget = isScreenA ? setIsMouseDownA : setIsMouseDownB;
    const setMousePosTarget = isScreenA ? setMousePosA : setMousePosB;

    const onMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
      const canvas = canvasRefTarget.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const pt: Point = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      setIsMouseDownTarget(true);

      if (activeTool === "text") {
        const label = prompt("Enter clinical observation:");
        if (label) {
          setAnnotationsTarget((prev) => [
            ...prev,
            { id: Date.now().toString(), type: "text", points: [pt], text: label },
          ]);
        }
        setIsMouseDownTarget(false);
      } else if (activeTool === "angle") {
        const nextPts = [...currentPointsTarget, pt];
        if (nextPts.length === 3) {
          const [p1, p2, p3] = nextPts;
          const v1 = { x: p1.x - p2.x, y: p1.y - p2.y };
          const v2 = { x: p3.x - p2.x, y: p3.y - p2.y };
          const dot = v1.x * v2.x + v1.y * v2.y;
          const mag1 = Math.sqrt(v1.x * v1.x + v1.y * v1.y);
          const mag2 = Math.sqrt(v2.x * v2.x + v2.y * v2.y);
          const deg = (Math.acos(Math.max(-1, Math.min(1, dot / (mag1 * mag2)))) * 180) / Math.PI;

          setAnnotationsTarget((prev) => [
            ...prev,
            { id: Date.now().toString(), type: "angle", points: nextPts, angleValue: parseFloat(deg.toFixed(1)) },
          ]);
          setCurrentPointsTarget([]);
        } else {
          setCurrentPointsTarget(nextPts);
        }
        setIsMouseDownTarget(false);
      } else {
        setCurrentPointsTarget([pt, pt]);
      }
    };

    const onMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
      const canvas = canvasRefTarget.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const pt: Point = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      setMousePosTarget(pt);

      if (activeTool === "freehand") {
        if (isScreenA ? isMouseDownA : isMouseDownB) {
          setCurrentPointsTarget((prev) => [...prev, pt]);
        }
      } else if (activeTool === "line" || activeTool === "arrow") {
        if (isScreenA ? isMouseDownA : isMouseDownB) {
          setCurrentPointsTarget((prev) => [prev[0], pt]);
        }
      }
    };

    const onMouseUp = () => {
      setIsMouseDownTarget(false);
      if (activeTool === "line" || activeTool === "arrow") {
        if (currentPointsTarget.length === 2) {
          setAnnotationsTarget((prev) => [
            ...prev,
            { id: Date.now().toString(), type: activeTool, points: currentPointsTarget },
          ]);
        }
        setCurrentPointsTarget([]);
      } else if (activeTool === "freehand") {
        if (currentPointsTarget.length > 1) {
          setAnnotationsTarget((prev) => [
            ...prev,
            { id: Date.now().toString(), type: "freehand", points: currentPointsTarget },
          ]);
        }
        setCurrentPointsTarget([]);
      }
    };

    return { onMouseDown, onMouseMove, onMouseUp };
  };

  const handlersA = setupCanvasInteraction(canvasARef, true);
  const handlersB = setupCanvasInteraction(canvasBRef, false);

  const renderCanvas = (
    canvas: HTMLCanvasElement | null,
    annotationsList: Annotation[],
    inProgressPoints: Point[],
    hoverPos: Point | null
  ) => {
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Optional Plumbline Reference Grid
    if (showPlumbGrid) {
      ctx.strokeStyle = "rgba(0, 148, 86, 0.25)";
      ctx.lineWidth = 1;
      const step = 80;
      for (let x = step; x < canvas.width; x += step) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, canvas.height);
        ctx.stroke();
      }
      // Central vertical plumb reference
      ctx.strokeStyle = "rgba(0, 230, 118, 0.5)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(canvas.width / 2, 0);
      ctx.lineTo(canvas.width / 2, canvas.height);
      ctx.stroke();
    }

    const renderPath = (pts: Point[], stroke = PEAK_GREEN, lineW = 3, dashed = false) => {
      if (pts.length < 2) return;
      ctx.beginPath();
      ctx.setLineDash(dashed ? [6, 4] : []);
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = lineW + 2;
      ctx.stroke();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineW;
      ctx.stroke();
      ctx.setLineDash([]);
    };

    const renderArrowHead = (from: Point, to: Point) => {
      const angle = Math.atan2(to.y - from.y, to.x - from.x);
      const headlen = 16;
      ctx.beginPath();
      ctx.moveTo(to.x, to.y);
      ctx.lineTo(to.x - headlen * Math.cos(angle - Math.PI / 6), to.y - headlen * Math.sin(angle - Math.PI / 6));
      ctx.moveTo(to.x, to.y);
      ctx.lineTo(to.x - headlen * Math.cos(angle + Math.PI / 6), to.y - headlen * Math.sin(angle + Math.PI / 6));
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.strokeStyle = PEAK_GREEN;
      ctx.lineWidth = 3;
      ctx.stroke();
    };

    annotationsList.forEach((ann) => {
      if (ann.type === "freehand" || ann.type === "line") {
        renderPath(ann.points);
      } else if (ann.type === "arrow") {
        renderPath(ann.points);
        renderArrowHead(ann.points[0], ann.points[1]);
      } else if (ann.type === "angle") {
        renderPath(ann.points);
        if (ann.angleValue !== undefined && ann.points[1]) {
          ctx.fillStyle = "#121212";
          ctx.strokeStyle = PEAK_GREEN;
          ctx.lineWidth = 1.5;
          const bx = ann.points[1].x + 14;
          const by = ann.points[1].y - 14;
          ctx.fillRect(bx - 4, by - 14, 58, 20);
          ctx.strokeRect(bx - 4, by - 14, 58, 20);
          ctx.fillStyle = PEAK_GREEN;
          ctx.font = "bold 13px monospace";
          ctx.fillText(`${ann.angleValue}°`, bx, by);
        }
      } else if (ann.type === "text" && ann.text && ann.points[0]) {
        ctx.fillStyle = "#000000";
        ctx.font = "bold 14px sans-serif";
        ctx.fillText(ann.text, ann.points[0].x + 1, ann.points[0].y + 1);
        ctx.fillStyle = PEAK_GREEN;
        ctx.fillText(ann.text, ann.points[0].x, ann.points[0].y);
      }
    });

    inProgressPoints.forEach((pt) => {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 5, 0, 2 * Math.PI);
      ctx.fillStyle = PEAK_GREEN;
      ctx.fill();
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = 2;
      ctx.stroke();
    });

    if (inProgressPoints.length > 1) {
      renderPath(inProgressPoints);
      if (activeTool === "arrow") renderArrowHead(inProgressPoints[0], inProgressPoints[1]);
    }

    if (activeTool === "angle" && hoverPos) {
      if (inProgressPoints.length === 1) {
        renderPath([inProgressPoints[0], hoverPos], "#00E676", 2, true);
      } else if (inProgressPoints.length === 2) {
        renderPath([inProgressPoints[0], inProgressPoints[1]]);
        renderPath([inProgressPoints[1], hoverPos], "#00E676", 2, true);

        const v1 = { x: inProgressPoints[0].x - inProgressPoints[1].x, y: inProgressPoints[0].y - inProgressPoints[1].y };
        const v2 = { x: hoverPos.x - inProgressPoints[1].x, y: hoverPos.y - inProgressPoints[1].y };
        const dot = v1.x * v2.x + v1.y * v2.y;
        const mag1 = Math.sqrt(v1.x * v1.x + v1.y * v1.y);
        const mag2 = Math.sqrt(v2.x * v2.x + v2.y * v2.y);
        const previewDeg = (Math.acos(Math.max(-1, Math.min(1, dot / (mag1 * mag2)))) * 180) / Math.PI;

        if (!isNaN(previewDeg)) {
          ctx.fillStyle = "#121212";
          ctx.strokeStyle = "#00E676";
          ctx.lineWidth = 1;
          const bx = inProgressPoints[1].x + 14;
          const by = inProgressPoints[1].y - 14;
          ctx.fillRect(bx - 4, by - 14, 62, 20);
          ctx.strokeRect(bx - 4, by - 14, 62, 20);
          ctx.fillStyle = "#00E676";
          ctx.font = "bold 13px monospace";
          ctx.fillText(`~${previewDeg.toFixed(1)}°`, bx, by);
        }
      }
    }
  };

  useEffect(() => {
    renderCanvas(canvasARef.current, annotationsA, currentPointsA, mousePosA);
  }, [annotationsA, currentPointsA, mousePosA, activeTool, showPlumbGrid]);

  useEffect(() => {
    if (dualMode) {
      renderCanvas(canvasBRef.current, annotationsB, currentPointsB, mousePosB);
    }
  }, [annotationsB, currentPointsB, mousePosB, activeTool, dualMode, showPlumbGrid]);

  const sendEmailReport = async () => {
    const angleList = [...annotationsA, ...annotationsB]
      .filter((a) => a.type === "angle" && a.angleValue !== undefined)
      .map((a) => `• Angle: ${a.angleValue}°`)
      .join("\n");

    const notes = [...annotationsA, ...annotationsB]
      .filter((a) => a.type === "text" && a.text)
      .map((a) => `• Note: ${a.text}`)
      .join("\n");

    const bodyContent = `PEAK PODIATRY CLINICAL GAIT REPORT\n` +
      `---------------------------------\n` +
      `Title: ${activeClipName}\n` +
      `Date: ${new Date().toLocaleDateString("en-GB")}\n` +
      `Duration: ${duration.toFixed(2)}s\n\n` +
      `MEASUREMENTS:\n` +
      `${angleList || "None recorded."}\n\n` +
      `CLINICAL OBSERVATIONS:\n` +
      `${notes || "None."}\n\n` +
      `Files saved to: ${videoStoragePath} and ${stillsStoragePath}\n` +
      `Recorded via Peak Podiatry +One Gait Lab.`;

    await navigator.clipboard.writeText(bodyContent);
    const savedStillPath = await exportSnapshot();

    const activeRec = recordings.find((r) => r.url === activeClipA);
    const attachments: string[] = [];
    const sessionStills = activeClipA ? sessionStillsRef.current[activeClipA] || [] : [];
    for (const sPath of sessionStills) {
      if (!attachments.includes(sPath)) attachments.push(sPath);
    }
    if (savedStillPath && !attachments.includes(savedStillPath)) {
      attachments.push(savedStillPath);
    }
    if (activeRec?.diskPath && activeRec.diskPath !== "Imported") {
      attachments.push(activeRec.diskPath);
    }

    const rawSubject = `Peak Podiatry Gait Report - ${activeClipName}`;
    try {
      const skipped = await invoke<string[]>("draft_outlook_email", {
        subject: rawSubject,
        body: bodyContent,
        attachmentPaths: attachments,
      });
      if (skipped && skipped.length > 0) {
        try {
          await invoke("open_in_explorer", { folderPath: videoStoragePath });
        } catch {}
        showToast(`Outlook draft opened, but ${skipped.join(", ")} exceeded 22 MB. Trim the clip to attach it — video folder opened.`);
      } else {
        showToast(`Outlook draft opened with ${Math.max(1, sessionStills.length)} still(s) & trial attached.`);
      }
    } catch {
      const subject = encodeURIComponent(rawSubject);
      const mailtoUri = `mailto:?subject=${subject}&body=${encodeURIComponent(bodyContent)}`;
      const anchor = document.createElement("a");
      anchor.href = mailtoUri;
      anchor.click();
      try {
        await invoke("open_in_explorer", { folderPath: stillsStoragePath });
      } catch {}
      showToast("Report copied to clipboard. Stills folder opened.");
    }
  };

  const activeGaitResult = activeClipA ? gaitResultsByUrl[activeClipA] : undefined;
  const activeViewLabel = activeGaitResult ? getViewAtTime(activeGaitResult.segments, currentTime) : null;
  const activeGaitMetrics = activeGaitResult ? computeLocalMetrics(activeGaitResult.events, currentTime) : null;

  const handleRunGaitDetection = async () => {
    if (!activeClipA) return;
    if (isAnalysingGait) {
      gaitAbortRef.current?.abort();
      setIsAnalysingGait(false);
      setGaitProgress(0);
      showToast("Gait detection cancelled.");
      return;
    }

    const controller = new AbortController();
    gaitAbortRef.current = controller;
    setIsAnalysingGait(true);
    setGaitProgress(0);
    setSelectedGaitEventId(null);

    try {
      const result = await analyseGaitVideo(
        activeClipA,
        (pct) => setGaitProgress(pct),
        controller.signal,
        currentTime
      );
      setGaitResultsByUrl((prev) => ({ ...prev, [activeClipA]: result }));
      const icCount = result.events.filter((e) => e.type === "IC").length;
      showToast(`Detected ${icCount} Initial Contact events across ${result.segments.length} view segment(s).`);
    } catch (err: any) {
      if (err?.name !== "AbortError") {
        console.error("Gait analysis error:", err);
        showToast("Gait detection could not complete on this clip.");
      }
    } finally {
      setIsAnalysingGait(false);
      setGaitProgress(0);
      gaitAbortRef.current = null;
    }
  };

  const addManualGaitMarker = (type: GaitEventType) => {
    if (!activeClipA) return;
    const t = videoARef.current?.currentTime ?? currentTime;
    const newId = `manual_${type}_${Date.now()}`;
    setGaitResultsByUrl((prev) => {
      const existing = prev[activeClipA] ?? { events: [], segments: [] };
      const sameType = existing.events.filter((e) => e.type === type);
      const nextSide = sameType.length % 2 === 0 ? "L" : "R";
      const updated = [
        ...existing.events,
        { id: newId, time: t, type, side: nextSide as "L" | "R", manual: true },
      ].sort((a, b) => a.time - b.time);
      return { ...prev, [activeClipA]: { ...existing, events: updated } };
    });
    setSelectedGaitEventId(newId);
    showToast(`Added ${type} marker at ${t.toFixed(2)}s`);
  };

  const nudgeSelectedGaitEvent = (frames: number) => {
    if (!activeClipA || !selectedGaitEventId) return;
    const delta = frames * (1 / 60);
    setGaitResultsByUrl((prev) => {
      const existing = prev[activeClipA];
      if (!existing) return prev;
      const updated = existing.events
        .map((ev) => {
          if (ev.id !== selectedGaitEventId) return ev;
          const nextTime = Math.max(0, Math.min(duration || 1, ev.time + delta));
          handleScrubberChange(nextTime);
          return { ...ev, time: nextTime };
        })
        .sort((a, b) => a.time - b.time);
      return { ...prev, [activeClipA]: { ...existing, events: updated } };
    });
  };

  const deleteSelectedGaitEvent = () => {
    if (!activeClipA || !selectedGaitEventId) return;
    setGaitResultsByUrl((prev) => {
      const existing = prev[activeClipA];
      if (!existing) return prev;
      return {
        ...prev,
        [activeClipA]: {
          ...existing,
          events: existing.events.filter((ev) => ev.id !== selectedGaitEventId),
        },
      };
    });
    setSelectedGaitEventId(null);
  };

  const handleAutoSyncIC = async () => {
    if (!dualMode || !activeClipA || !activeClipB) return;
    if (isAnalysingGait) return;

    setIsAnalysingGait(true);
    setGaitProgress(0);
    try {
      let resA = gaitResultsByUrl[activeClipA];
      if (!resA || !resA.events.some((e) => e.type === "IC")) {
        resA = await analyseGaitVideo(activeClipA, (pct) => setGaitProgress(Math.round(pct / 2)), undefined, currentTime);
        setGaitResultsByUrl((prev) => ({ ...prev, [activeClipA]: resA }));
      }
      let resB = gaitResultsByUrl[activeClipB];
      if (!resB || !resB.events.some((e) => e.type === "IC")) {
        const bAnchor = videoBRef.current?.currentTime ?? currentTime;
        resB = await analyseGaitVideo(activeClipB, (pct) => setGaitProgress(50 + Math.round(pct / 2)), undefined, bAnchor);
        setGaitResultsByUrl((prev) => ({ ...prev, [activeClipB]: resB }));
      }

      const icsA = resA.events.filter((e) => e.type === "IC");
      const icsB = resB.events.filter((e) => e.type === "IC");
      if (!icsA.length || !icsB.length) {
        showToast("No Initial Contact markers found on one or both clips. Add manually with 'I' or re-scan.");
        return;
      }

      // Match first same-foot IC (L-to-L or R-to-R), falling back to first IC on each
      let matchA = icsA[0];
      let matchB = icsB.find((e) => e.side === matchA.side) || icsB[0];
      if (matchB.side !== matchA.side) {
        const altA = icsA.find((e) => e.side === matchB.side);
        if (altA) matchA = altA;
      }

      const newOffset = Number((matchB.time - matchA.time).toFixed(3));
      setSyncOffset(newOffset);
      if (videoARef.current) {
        videoARef.current.pause();
        videoARef.current.currentTime = matchA.time;
      }
      if (videoBRef.current) {
        videoBRef.current.pause();
        videoBRef.current.currentTime = Math.max(0, matchB.time);
      }
      setIsPlaying(false);
      setCurrentTime(matchA.time);
      showToast(`Synced to ${matchA.side} Initial Contact (offset ${newOffset >= 0 ? "+" : ""}${newOffset.toFixed(2)}s).`);
    } catch (err) {
      console.error("Auto-sync IC failed:", err);
      showToast("Auto-sync could not complete on these clips.");
    } finally {
      setIsAnalysingGait(false);
      setGaitProgress(0);
    }
  };

  const handleSaveTrim = async () => {
    if (!activeClipA || isTrimming) return;
    const start = trimIn ?? 0;
    const end = trimOut ?? duration;
    const trimDuration = end - start;
    if (!isFinite(trimDuration) || trimDuration < 0.25) {
      showToast("Set a valid In and Out range (at least 0.25s) before trimming.");
      return;
    }

    setIsTrimming(true);
    setTrimProgress(0);
    if (videoARef.current) {
      videoARef.current.pause();
      setIsPlaying(false);
    }

    try {
      const hiddenVideo = document.createElement("video");
      hiddenVideo.src = activeClipA;
      hiddenVideo.muted = true;
      hiddenVideo.playsInline = true;
      hiddenVideo.preload = "auto";

      await new Promise<void>((resolve, reject) => {
        hiddenVideo.onloadedmetadata = () => resolve();
        hiddenVideo.onerror = () => reject(new Error("Could not load video for trimming."));
      });

      const canvas = document.createElement("canvas");
      canvas.width = hiddenVideo.videoWidth || 1280;
      canvas.height = hiddenVideo.videoHeight || 720;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas context unavailable.");

      // Cap bitrate so trimmed clip stays safely under Outlook's 22 MB limit (target max 20 MB)
      const targetBitsPerSec = Math.max(
        1_500_000,
        Math.min(14_000_000, Math.floor((20 * 1024 * 1024 * 8) / trimDuration))
      );

      const mimeOptions = [
        "video/mp4;codecs=avc1",
        "video/mp4",
        "video/webm;codecs=vp9",
        "video/webm",
      ];
      const mime = mimeOptions.find((m) => MediaRecorder.isTypeSupported(m)) || "";
      const stream = canvas.captureStream(60);
      const recorder = new MediaRecorder(stream, {
        ...(mime ? { mimeType: mime } : {}),
        videoBitsPerSecond: targetBitsPerSec,
      });

      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };

      const donePromise = new Promise<Blob>((resolve) => {
        recorder.onstop = () => {
          resolve(new Blob(chunks, { type: mime || "video/mp4" }));
        };
      });

      if (Math.abs(hiddenVideo.currentTime - start) >= 0.01) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 400);
          hiddenVideo.addEventListener(
            "seeked",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true }
          );
          hiddenVideo.currentTime = start;
        });
      }

      recorder.start(100);
      await hiddenVideo.play();

      const pump = () => {
        if (hiddenVideo.paused || hiddenVideo.ended || hiddenVideo.currentTime >= end) {
          hiddenVideo.pause();
          if (recorder.state !== "inactive") recorder.stop();
          return;
        }
        ctx.drawImage(hiddenVideo, 0, 0, canvas.width, canvas.height);
        const pct = Math.min(99, Math.max(0, Math.round(((hiddenVideo.currentTime - start) / trimDuration) * 100)));
        setTrimProgress(pct);
        requestAnimationFrame(pump);
      };
      requestAnimationFrame(pump);

      const blob = await donePromise;
      const ext = mime.includes("mp4") ? "mp4" : "webm";
      const url = URL.createObjectURL(blob);
      const now = new Date();
      const baseName = (activeClipName || "Trial").replace(/_Trim$/, "");
      const trimTitle = `${baseName}_Trim`;
      const filename = `${trimTitle}_${now.toTimeString().split(" ")[0].replace(/:/g, "-")}.${ext}`;
      const newId = Date.now().toString();

      try {
        const b64 = await blobToBase64(blob);
        await invoke("save_file_to_disk", {
          base64Data: b64,
          targetDir: videoStoragePath,
          filename,
        });
      } catch (err) {
        console.error("Trim save to disk failed:", err);
      }

      const fullDiskPath = `${videoStoragePath}\${filename}`;
      await persistRecording(newId, trimTitle, blob, fullDiskPath, now);

      const newRec: SavedRecording = {
        id: newId,
        name: trimTitle,
        url,
        blob,
        diskPath: fullDiskPath,
        timestamp: now,
      };

      setRecordings((prev) => [newRec, ...prev]);
      setActiveClipA(url);
      setActiveClipName(trimTitle);
      setTrimIn(null);
      setTrimOut(null);
      setTrimModeOpen(false);
      const mb = (blob.size / (1024 * 1024)).toFixed(1);
      showToast(`Trimmed clip saved (${mb} MB) and loaded into Screen A.`);
    } catch (err) {
      console.error("Trim failed:", err);
      showToast("Could not trim this clip.");
    } finally {
      setIsTrimming(false);
      setTrimProgress(0);
    }
  };

  const commitActiveRename = async () => {
    setIsRenamingActive(false);
    const cleaned = activeClipName.trim().replace(/[\\/:*?"<>|]/g, "_");
    if (!cleaned || !activeClipA) return;
    setActiveClipName(cleaned);

    const target = recordings.find((r) => r.url === activeClipA);
    if (!target || target.name === cleaned) return;

    let updatedDiskPath = target.diskPath;
    if (target.diskPath && target.diskPath !== "Imported") {
      try {
        updatedDiskPath = await invoke<string>("rename_file_on_disk", {
          oldPath: target.diskPath,
          newBaseName: cleaned,
        });
      } catch (err) {
        console.error("Disk rename failed:", err);
      }
    }

    setRecordings((prev) =>
      prev.map((r) =>
        r.id === target.id ? { ...r, name: cleaned, diskPath: updatedDiskPath } : r
      )
    );
    try {
      if (target.blob) await persistRecording(target.id, cleaned, target.blob, updatedDiskPath || "", target.timestamp);
    } catch (err) {
      console.error("Persist rename failed:", err);
    }
    showToast(`Renamed to "${cleaned}"`);
  };

  const applyDatePreset = (daysBack: number) => {
    const end = new Date();
    const start = new Date();
    start.setDate(end.getDate() - daysBack);
    const fmt = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    setDateFrom(fmt(start));
    setDateTo(fmt(end));
  };

  const filteredRecordings = recordings
    .filter((rec) => {
      const q = librarySearch.trim().toLowerCase();
      if (q && !rec.name.toLowerCase().includes(q)) return false;

      const recTime = new Date(rec.timestamp).getTime();
      if (dateFrom) {
        const startMs = new Date(`${dateFrom}T00:00:00`).getTime();
        if (recTime < startMs) return false;
      }
      if (dateTo) {
        const endMs = new Date(`${dateTo}T23:59:59.999`).getTime();
        if (recTime > endMs) return false;
      }
      return true;
    })
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

  return (
    <div className="flex flex-col h-screen w-screen bg-[#121212] text-gray-100 font-sans select-none overflow-hidden">
      <input 
        type="file" 
        ref={fileInputRef} 
        onChange={handleImportVideo} 
        accept="video/*" 
        className="hidden" 
      />

      {/* Header - Distinct Branding Lockup */}
      <header className="relative flex items-center justify-between px-6 py-2 bg-[#161616] border-b border-[#262626] z-30">
        <div className="flex items-center gap-3.5 z-10">
          <img 
            src="/peak-logo.png" 
            alt="Peak Podiatry" 
            className="h-7 w-auto object-contain drop-shadow-sm" 
          />
          <div className="h-5 w-[1px] bg-gray-700" />
          <img 
            src="/plus-one-logo.png" 
            alt="+One" 
            className="h-7 w-auto object-contain drop-shadow-sm" 
          />
          <button
            onClick={() => setDrawerOpen(!drawerOpen)}
            className="ml-2 flex items-center gap-2 px-3 py-1.5 rounded bg-[#202020] hover:bg-[#282828] text-xs text-gray-200 border border-[#333333] cursor-pointer"
          >
            <Folder className="w-3.5 h-3.5 text-[#009456]" /> Library ({recordings.length})
          </button>
        </div>

        <div className="absolute left-1/2 -translate-x-1/2 flex items-center gap-2 z-20">
          <button
            onClick={() => setPrimaryMode("capture")}
            className={`flex items-center gap-2 px-6 py-2 rounded font-bold text-xs uppercase tracking-wider transition cursor-pointer ${
              primaryMode === "capture" ? "bg-[#009456] text-white shadow-[0_0_12px_rgba(0,148,86,0.4)]" : "bg-[#252525] text-gray-400 hover:text-white"
            }`}
          >
            <Camera className="w-4 h-4" /> Capture
          </button>
          <button
            onClick={() => {
              setPrimaryMode("analysis");
              setTimeout(syncCanvasDimensions, 50);
            }}
            className={`flex items-center gap-2 px-6 py-2 rounded font-bold text-xs uppercase tracking-wider transition cursor-pointer ${
              primaryMode === "analysis" ? "bg-[#009456] text-white shadow-[0_0_12px_rgba(0,148,86,0.4)]" : "bg-[#252525] text-gray-400 hover:text-white"
            }`}
          >
            <Compass className="w-4 h-4" /> Analysis
          </button>
        </div>

        <div className="flex items-center gap-2.5 z-10">
          <button
            onClick={() => handleOpenFolder(videoStoragePath)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#202020] hover:bg-[#282828] text-xs text-gray-200 border border-[#333333] cursor-pointer"
            title="Open Video Folder in File Explorer"
          >
            <FolderOpen className="w-3.5 h-3.5 text-[#009456]" /> Videos
          </button>

          <button
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#202020] hover:bg-[#282828] text-xs text-gray-200 border border-[#333333] cursor-pointer"
            title="Import an existing video from disk"
          >
            <UploadCloud className="w-3.5 h-3.5 text-[#009456]" /> Import
          </button>

          <button
            onClick={handleCheckUpdate}
            disabled={checkingUpdate}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#202020] hover:bg-[#282828] text-xs text-gray-200 border border-[#333333] cursor-pointer"
            title="Check for software updates from GitHub"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#009456] ${checkingUpdate ? "animate-spin" : ""}`} />
            {checkingUpdate ? "Checking..." : "Update"}
          </button>


        </div>
      </header>

      {/* Main Viewport Container */}
      <div className="relative flex flex-1 overflow-hidden">
        {/* Drawer */}
        <div
          className={`absolute left-0 top-0 bottom-0 w-84 bg-[#161616] border-r border-[#282828] z-40 transition-transform duration-300 flex flex-col ${
            drawerOpen ? "translate-x-0" : "-translate-x-full"
          }`}
        >
          <div className="flex flex-col gap-2.5 p-4 border-b border-[#282828]">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-bold uppercase tracking-wider text-gray-400">
                Saved Videos ({filteredRecordings.length}/{recordings.length})
              </h2>
              <div className="flex items-center gap-2">
                <button 
                  onClick={() => handleOpenFolder(videoStoragePath)} 
                  title="Open Saved Videos in File Explorer"
                  className="text-gray-400 hover:text-[#009456] p-1 cursor-pointer"
                >
                  <FolderOpen className="w-4 h-4" />
                </button>
                <button onClick={() => setDrawerOpen(false)} className="text-gray-400 hover:text-white text-xs cursor-pointer">✕</button>
              </div>
            </div>

            <input
              type="text"
              value={librarySearch}
              onChange={(e) => setLibrarySearch(e.target.value)}
              placeholder="Search patient or trial name..."
              className="w-full bg-[#121212] border border-[#333333] focus:border-[#009456] rounded px-2.5 py-1.5 text-xs text-white outline-none"
            />

            <div className="grid grid-cols-2 gap-1.5">
              <div>
                <label className="block text-[9px] uppercase tracking-wider text-gray-500 mb-0.5">From</label>
                <input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="w-full bg-[#121212] border border-[#333333] focus:border-[#009456] rounded px-2 py-1 text-[11px] text-gray-200 outline-none cursor-pointer"
                />
              </div>
              <div>
                <label className="block text-[9px] uppercase tracking-wider text-gray-500 mb-0.5">To</label>
                <input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="w-full bg-[#121212] border border-[#333333] focus:border-[#009456] rounded px-2 py-1 text-[11px] text-gray-200 outline-none cursor-pointer"
                />
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => applyDatePreset(0)}
                className="px-2 py-1 rounded bg-[#222222] hover:bg-[#2c2c2c] text-[10px] font-bold text-gray-300 border border-[#333333] cursor-pointer"
              >
                Today
              </button>
              <button
                type="button"
                onClick={() => applyDatePreset(7)}
                className="px-2 py-1 rounded bg-[#222222] hover:bg-[#2c2c2c] text-[10px] font-bold text-gray-300 border border-[#333333] cursor-pointer"
              >
                7d
              </button>
              <button
                type="button"
                onClick={() => applyDatePreset(30)}
                className="px-2 py-1 rounded bg-[#222222] hover:bg-[#2c2c2c] text-[10px] font-bold text-gray-300 border border-[#333333] cursor-pointer"
              >
                30d
              </button>
              {(librarySearch || dateFrom || dateTo) && (
                <button
                  type="button"
                  onClick={() => {
                    setLibrarySearch("");
                    setDateFrom("");
                    setDateTo("");
                  }}
                  className="ml-auto px-2 py-1 rounded bg-[#222222] hover:text-red-400 text-[10px] text-gray-400 border border-[#333333] cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
          <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
            {filteredRecordings.length === 0 ? (
              <p className="text-xs text-gray-600 text-center py-8">
                {recordings.length === 0
                  ? "No recordings captured or imported yet."
                  : "No trials match your search or date range."}
              </p>
            ) : (
              filteredRecordings.map((rec) => (
                <div 
                  key={rec.id} 
                  className="p-3 bg-[#202020] hover:bg-[#242424] rounded border border-gray-800 flex flex-col gap-2 transition"
                >
                  <div className="flex items-center justify-between">
                    {editingId === rec.id ? (
                      <div className="flex items-center gap-1 flex-1 mr-2">
                        <input
                          type="text"
                          value={renameText}
                          onChange={(e) => setRenameText(e.target.value)}
                          className="w-full bg-[#121212] text-xs px-2 py-0.5 rounded border border-[#009456] text-white"
                        />
                        <button
                          onClick={async () => {
                            if (rec.blob) {
                              await persistRecording(rec.id, renameText, rec.blob, rec.diskPath || "", rec.timestamp);
                            }
                            setRecordings((prev) => prev.map((r) => (r.id === rec.id ? { ...r, name: renameText } : r)));
                            if (activeClipA === rec.url) setActiveClipName(renameText);
                            setEditingId(null);
                          }}
                          className="text-[#009456]"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <span className="text-xs font-bold text-gray-200 truncate">{rec.name}</span>
                    )}
                    <div className="flex items-center gap-1">
                      <button 
                        onClick={() => {
                          const a = document.createElement("a");
                          a.href = rec.url;
                          a.download = `${rec.name}.mp4`;
                          a.click();
                          showToast(`Exported ${rec.name}.mp4`);
                        }} 
                        className="text-gray-500 hover:text-[#009456] p-1 cursor-pointer"
                        title="Download/Export File"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                      <button onClick={() => { setEditingId(rec.id); setRenameText(rec.name); }} className="text-gray-500 hover:text-white p-1 cursor-pointer">
                        <Edit2 className="w-3 h-3" />
                      </button>
                      <button onClick={(e) => handleDeleteRecording(rec.id, e)} className="text-gray-500 hover:text-red-400 p-1 cursor-pointer">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-1 border-t border-gray-800/60">
                    <span className="text-[10px] text-gray-500 font-mono">
                      {new Date(rec.timestamp).toLocaleDateString("en-GB")} • {new Date(rec.timestamp).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}
                    </span>
                    
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => {
                          setActiveClipA(rec.url);
                          setActiveClipName(rec.name);
                          setPrimaryMode("analysis");
                          if (videoARef.current) videoARef.current.load();
                          setTimeout(syncCanvasDimensions, 50);
                          showToast(`Loaded "${rec.name}" to Left screen`);
                        }}
                        className="px-2.5 py-1 rounded bg-[#2b2b2b] hover:bg-[#009456] text-gray-200 hover:text-white text-[11px] font-bold cursor-pointer transition"
                      >
                        Left
                      </button>
                      <button
                        onClick={() => {
                          setActiveClipB(rec.url);
                          setDualMode(true);
                          setPrimaryMode("analysis");
                          if (videoBRef.current) videoBRef.current.load();
                          setTimeout(syncCanvasDimensions, 50);
                          showToast(`Loaded "${rec.name}" to Right screen`);
                        }}
                        className="px-2.5 py-1 rounded bg-[#2b2b2b] hover:bg-[#009456] text-gray-200 hover:text-white text-[11px] font-bold cursor-pointer transition"
                      >
                        Right
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Viewport Canvas */}
        <main className="relative flex-1 bg-black flex items-center justify-center overflow-hidden">
          {primaryMode === "capture" ? (
            <div className="relative w-full h-full flex items-center justify-center">
              <video 
                ref={videoLiveRef} 
                autoPlay 
                playsInline 
                muted 
                className="w-full h-full object-contain" 
              />
              {isRecording && (
                <div className="absolute top-6 left-6 flex items-center gap-2 bg-black/80 px-4 py-2 rounded-full border border-red-500/50">
                  <span className="w-3 h-3 rounded-full bg-red-500 animate-ping" />
                  <span className="text-xs font-bold text-red-400 tracking-wider">RECORDING RUN</span>
                </div>
              )}
              {!cameraActive && (
                <div className="absolute flex flex-col items-center gap-3 bg-[#1e1e1e] p-6 rounded-lg border border-[#2a2a2a] text-center max-w-md">
                  <VideoOff className="w-8 h-8 text-gray-400" />
                  <p className="text-xs text-gray-400">{cameraErrorMsg || "Camera feed initializing..."}</p>
                  <button
                    onClick={startCamera}
                    className="flex items-center gap-2 px-4 py-2 bg-[#2a2a2a] hover:bg-[#333333] text-[#009456] text-xs rounded border border-[#009456]/40 font-semibold cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Retry Camera Feed
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="relative w-full h-full flex">
              {/* Screen A */}
              <div 
                ref={containerARef} 
                className="relative flex-1 h-full flex items-center justify-center bg-black"
              >
                <video
                  ref={videoARef}
                  src={activeClipA || ""}
                  playsInline
                  muted
                  preload="auto"
                  onTimeUpdate={() => {
                    if (videoARef.current && !isSeekingRef.current) {
                      setCurrentTime(videoARef.current.currentTime);
                    }
                  }}
                  onLoadedMetadata={() => {
                    if (videoARef.current) {
                      setDuration(videoARef.current.duration);
                      syncCanvasDimensions();
                    }
                  }}
                  className="w-full h-full object-contain pointer-events-none"
                />
                <canvas
                  ref={canvasARef}
                  onMouseDown={handlersA.onMouseDown}
                  onMouseMove={handlersA.onMouseMove}
                  onMouseUp={handlersA.onMouseUp}
                  className="absolute inset-0 w-full h-full cursor-crosshair z-20"
                />
                <div className="absolute top-3 left-3 bg-black/60 px-2 py-0.5 rounded text-[10px] text-gray-400 border border-gray-800">
                  LEFT (PRIMARY)
                </div>
                {activeViewLabel && (
                  <div className="absolute top-3 right-3 flex flex-col items-end gap-1 z-30 pointer-events-auto">
                    <div className="flex items-center gap-2 bg-black/75 px-2.5 py-1 rounded border border-[#009456]/60 text-[10px] font-mono text-gray-100">
                      <span className="text-[#009456] font-bold">VIEW:</span>
                      <span>{activeViewLabel}</span>
                      {activeGaitMetrics && (
                        <span className="px-1.5 py-0.2 rounded bg-[#009456]/25 text-[#00E676] font-bold">
                          {activeGaitMetrics.gaitType}
                        </span>
                      )}
                      <button
                        onClick={() => {
                          if (!activeClipA) return;
                          setGaitResultsByUrl((prev) => {
                            const copy = { ...prev };
                            delete copy[activeClipA];
                            return copy;
                          });
                          setSelectedGaitEventId(null);
                        }}
                        className="ml-1 text-gray-400 hover:text-white cursor-pointer"
                        title="Clear gait detection overlay for this clip"
                      >
                        ✕
                      </button>
                    </div>
                    {activeGaitMetrics && (
                      <div className="flex items-center gap-3 bg-black/75 px-2.5 py-1 rounded border border-gray-800 text-[10px] font-mono text-gray-300">
                        <span>CAD: <strong className="text-white">{activeGaitMetrics.cadenceSpm}</strong> spm</span>
                        {activeGaitMetrics.contactTimeMs !== null && (
                          <span>GCT: <strong className="text-[#00E676]">{activeGaitMetrics.contactTimeMs}</strong> ms</span>
                        )}
                        {activeGaitMetrics.flightOrDoubleSupportMs !== null && (
                          <span>
                            {activeGaitMetrics.gaitType === "RUN" ? "FLT" : "DS"}:{" "}
                            <strong className="text-white">{activeGaitMetrics.flightOrDoubleSupportMs}</strong> ms
                          </span>
                        )}
                        {activeGaitMetrics.dutyFactorPct !== null && (
                          <span>DF: <strong className="text-white">{activeGaitMetrics.dutyFactorPct}%</strong></span>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Screen B */}
              {dualMode && (
                <div 
                  ref={containerBRef} 
                  className="relative flex-1 h-full border-l border-[#282828] flex items-center justify-center bg-black"
                >
                  <video
                    ref={videoBRef}
                    src={activeClipB || ""}
                    playsInline
                    muted
                    preload="auto"
                    className="w-full h-full object-contain pointer-events-none"
                  />
                  <canvas
                    ref={canvasBRef}
                    onMouseDown={handlersB.onMouseDown}
                    onMouseMove={handlersB.onMouseMove}
                    onMouseUp={handlersB.onMouseUp}
                    className="absolute inset-0 w-full h-full cursor-crosshair z-20"
                  />
                  <div className="absolute top-3 left-3 bg-black/60 px-2 py-0.5 rounded text-[10px] text-gray-400 border border-gray-800">
                    RIGHT (SPLIT)
                  </div>
                  <button
                    onClick={() => setDualMode(false)}
                    className="absolute top-3 right-3 bg-black/70 text-gray-400 hover:text-white px-2 py-0.5 rounded text-xs cursor-pointer z-30"
                  >
                    ✕ Close
                  </button>
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {/* Settings Modal */}
      {settingsOpen && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-xs flex items-center justify-center z-50">
          <div className="bg-[#1c1c1c] border border-[#2e2e2e] rounded-lg w-96 p-5 flex flex-col gap-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#282828] pb-3">
              <h3 className="text-sm font-bold tracking-wide text-gray-200 uppercase flex items-center gap-2">
                <Settings className="w-4 h-4 text-[#009456]" /> Device & Storage Settings
              </h3>
              <button onClick={() => setSettingsOpen(false)} className="text-gray-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-col gap-4">
              <div>
                <label className="text-[11px] font-bold text-gray-400 uppercase tracking-wider block mb-1">
                  Active Video Capture Device
                </label>
                <select
                  value={selectedDeviceId}
                  onChange={(e) => setSelectedDeviceId(e.target.value)}
                  style={{ WebkitAppearance: "none", appearance: "none" }}
                  className="w-full bg-[#121212] border border-[#333333] rounded px-3 py-2 text-xs text-white outline-none cursor-pointer"
                >
                  {availableDevices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId} className="bg-[#181818] text-white">
                      {d.label || `Camera ${d.deviceId.slice(0, 5)}`}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-[11px] font-bold text-gray-400 uppercase tracking-wider block mb-1">
                  Target Framerate
                </label>
                <select
                  value={preferredFrameRate}
                  onChange={(e) => setPreferredFrameRate(e.target.value)}
                  style={{ WebkitAppearance: "none", appearance: "none" }}
                  className="w-full bg-[#121212] border border-[#333333] rounded px-3 py-2 text-xs text-white outline-none cursor-pointer"
                >
                  <option value="60" className="bg-[#181818] text-white">60 FPS (Clinical Standard)</option>
                  <option value="120" className="bg-[#181818] text-white">120 FPS (High Speed Running)</option>
                  <option value="30" className="bg-[#181818] text-white">30 FPS (Low Latency)</option>
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-bold text-gray-400 uppercase tracking-wider">
                    Video Directory (SSD)
                  </label>
                  <button 
                    onClick={() => handleOpenFolder(videoStoragePath)} 
                    className="text-[11px] text-[#009456] hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <ExternalLink className="w-3 h-3" /> View in Explorer
                  </button>
                </div>
                <input
                  type="text"
                  value={videoStoragePath}
                  onChange={(e) => setVideoStoragePath(e.target.value)}
                  className="w-full bg-[#121212] border border-[#333333] rounded px-3 py-1.5 text-xs text-white outline-none"
                  placeholder="C:\Users\Public\Videos\GaitVideos"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-bold text-gray-400 uppercase tracking-wider">
                    Stills / Pictures Directory (SSD)
                  </label>
                  <button 
                    onClick={() => handleOpenFolder(stillsStoragePath)} 
                    className="text-[11px] text-[#009456] hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <ExternalLink className="w-3 h-3" /> View in Explorer
                  </button>
                </div>
                <input
                  type="text"
                  value={stillsStoragePath}
                  onChange={(e) => setStillsStoragePath(e.target.value)}
                  className="w-full bg-[#121212] border border-[#333333] rounded px-3 py-1.5 text-xs text-white outline-none"
                  placeholder="C:\Users\Public\Pictures\GaitStills"
                />
              </div>

              <div>
                <label className="text-[11px] font-bold text-gray-400 uppercase tracking-wider block mb-1">
                  Default File Prefix
                </label>
                <input
                  type="text"
                  value={namingPrefix}
                  onChange={(e) => setNamingPrefix(e.target.value)}
                  className="w-full bg-[#121212] border border-[#333333] rounded px-3 py-1.5 text-xs text-white outline-none"
                  placeholder="Gait"
                />
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <button
                onClick={() => {
                  setSettingsOpen(false);
                  if (primaryMode === "capture") startCamera();
                }}
                className="px-4 py-1.5 rounded bg-[#009456] hover:bg-[#007a46] text-white font-bold text-xs cursor-pointer"
              >
                Save & Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Footer Controls */}
      <footer className="px-6 py-3 bg-[#181818] border-t border-[#282828] z-30">
        {primaryMode === "capture" ? (
          /* Perfectly Centered Capture Controls with Naming & Quick Tags */
          <div className="relative flex items-center justify-between w-full gap-3">
            <div className="flex items-center gap-2 z-10">
              <button
                onClick={() => setSettingsOpen(true)}
                className="p-2 rounded bg-[#222222] hover:bg-[#2c2c2c] text-gray-300 hover:text-white border border-[#333333] cursor-pointer"
                title="Lab & Camera Settings"
              >
                <Settings className="w-4 h-4 text-[#009456]" />
              </button>
              <div className="flex items-center gap-1.5 bg-[#202020] px-2.5 py-1.5 rounded border border-[#333333]">
                <span className="text-[10px] font-bold uppercase text-gray-400">Title:</span>
                <input
                  type="text"
                  value={namingPrefix}
                  onChange={(e) => setNamingPrefix(e.target.value)}
                  disabled={isRecording}
                  placeholder="Gait"
                  className="bg-transparent text-xs text-white focus:outline-none w-36"
                />
              </div>
            </div>

            <div className="absolute left-1/2 -translate-x-1/2">
              <button
                onClick={toggleRecording}
                className={`flex items-center gap-2 px-10 py-2.5 rounded font-bold text-xs uppercase tracking-wider transition cursor-pointer shadow-lg ${
                  isRecording ? "bg-red-600 hover:bg-red-700 text-white" : "bg-[#009456] hover:bg-[#007a46] text-white"
                }`}
              >
                {isRecording ? <Square className="w-4 h-4 fill-white" /> : <Camera className="w-4 h-4" />}
                {isRecording ? "Stop & Analyse" : "Start Capture"}
              </button>
            </div>

            <div className="flex items-center gap-1 z-10">
              {["Barefoot", "Shod", "Orthotic", "Posterior", "Side"].map((tag) => (
                <button
                  key={tag}
                  type="button"
                  disabled={isRecording}
                  onClick={() =>
                    setNamingPrefix((prev) => {
                      const clean = prev.trim().replace(/_+$/, "");
                      return clean ? `${clean}_${tag}` : tag;
                    })
                  }
                  className="px-2 py-1 rounded bg-[#202020] hover:bg-[#2c2c2c] text-[10px] text-gray-300 hover:text-white border border-[#333333] cursor-pointer disabled:opacity-40"
                  title={`Append _${tag} to recording title`}
                >
                  +{tag}
                </button>
              ))}
            </div>
          </div>
        ) : (
          /* Analysis Control Layout */
          <div className="flex flex-col gap-2.5">
            {trimModeOpen && activeClipA && (
              <div className="flex items-center justify-between bg-[#1e1e1e] px-3 py-1.5 rounded border border-amber-500/40 text-xs">
                <div className="flex items-center gap-2">
                  <span className="flex items-center gap-1.5 font-bold text-amber-400 uppercase tracking-wider text-[10px]">
                    <Scissors className="w-3.5 h-3.5" /> Trim Clip
                  </span>
                  <span className="text-gray-500">|</span>
                  <button
                    type="button"
                    onClick={() => setTrimIn(currentTime)}
                    disabled={isTrimming}
                    className="px-2.5 py-1 rounded bg-[#282828] hover:bg-[#333333] text-gray-200 border border-[#3a3a3a] cursor-pointer disabled:opacity-40"
                    title="Set trim start to current scrubber position"
                  >
                    Set Start ({(trimIn ?? 0).toFixed(1)}s)
                  </button>
                  <button
                    type="button"
                    onClick={() => setTrimOut(currentTime)}
                    disabled={isTrimming}
                    className="px-2.5 py-1 rounded bg-[#282828] hover:bg-[#333333] text-gray-200 border border-[#3a3a3a] cursor-pointer disabled:opacity-40"
                    title="Set trim end to current scrubber position"
                  >
                    Set End ({(trimOut ?? duration).toFixed(1)}s)
                  </button>
                  <span className="text-[11px] font-mono text-gray-400 ml-1">
                    Length:{" "}
                    <strong className="text-white">
                      {Math.max(0, (trimOut ?? duration) - (trimIn ?? 0)).toFixed(1)}s
                    </strong>
                  </span>
                  <span className="text-[10px] text-gray-500 ml-2">
                    <span className="text-amber-400 font-semibold">Amber</span> = Kept • <span className="text-gray-400">Dark</span> = Cut
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSaveTrim}
                    disabled={isTrimming}
                    className="flex items-center gap-1.5 px-3 py-1 rounded bg-amber-500 hover:bg-amber-600 text-black font-bold text-xs cursor-pointer disabled:opacity-50"
                  >
                    <Scissors className="w-3.5 h-3.5" />
                    {isTrimming ? `Saving ${trimProgress}%...` : "Save Trim"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTrimIn(null);
                      setTrimOut(null);
                      setTrimModeOpen(false);
                    }}
                    disabled={isTrimming}
                    className="px-2 py-1 rounded text-gray-400 hover:text-white hover:bg-[#2a2a2a] cursor-pointer disabled:opacity-40"
                    title="Close trim bar"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {/* Timeline Scrubber */}
            <div className="relative flex items-center gap-4 w-full">
              <span className="text-xs font-mono text-gray-400 w-14">{currentTime.toFixed(2)}s</span>
              
              <div className="relative flex-1 flex items-center h-7">
                {trimModeOpen && duration > 0 && (() => {
                  const startPct = Math.max(0, Math.min(100, ((trimIn ?? 0) / duration) * 100));
                  const endPct = Math.max(startPct, Math.min(100, ((trimOut ?? duration) / duration) * 100));
                  return (
                    <div className="absolute inset-x-0 bottom-0 h-3.5 rounded bg-[#181818] border border-[#333333] pointer-events-none z-10 overflow-hidden">
                      {/* Cut section (before Start) */}
                      <div
                        className="absolute inset-y-0 left-0 bg-black/75"
                        style={{ width: `${startPct}%` }}
                      />
                      {/* Kept clip section (between Start and End) */}
                      <div
                        className="absolute inset-y-0 bg-amber-400/25 border-y-2 border-amber-400"
                        style={{
                          left: `${startPct}%`,
                          width: `${Math.max(0.5, endPct - startPct)}%`,
                        }}
                      >
                        <div className="absolute inset-y-0 left-0 w-1.5 bg-amber-400" />
                        <div className="absolute inset-y-0 right-0 w-1.5 bg-amber-400" />
                      </div>
                      {/* Cut section (after End) */}
                      <div
                        className="absolute inset-y-0 right-0 bg-black/75"
                        style={{ left: `${endPct}%` }}
                      />
                    </div>
                  );
                })()}
                {activeGaitResult && duration > 0 && (
                  <div className="absolute inset-x-0 top-0 h-3 pointer-events-none z-20">
                    {activeGaitResult.events.map((ev) => {
                      const pct = Math.max(0, Math.min(100, (ev.time / duration) * 100));
                      const isSel = ev.id === selectedGaitEventId;
                      const colour =
                        ev.type === "IC"
                          ? "bg-[#00E676]"
                          : ev.type === "MS"
                          ? "bg-amber-400"
                          : "bg-sky-400";
                      return (
                        <button
                          key={ev.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedGaitEventId(ev.id);
                            if (videoARef.current) {
                              videoARef.current.pause();
                              setIsPlaying(false);
                            }
                            handleScrubberChange(ev.time);
                          }}
                          style={{ left: `${pct}%` }}
                          title={`${ev.type} (${ev.side}) @ ${ev.time.toFixed(2)}s — click to jump`}
                          className={`pointer-events-auto absolute -translate-x-1/2 top-0 w-2 h-3 rounded-sm cursor-pointer transition ${colour} ${
                            isSel ? "ring-2 ring-white scale-125 z-30" : "opacity-80 hover:opacity-100"
                          }`}
                        />
                      );
                    })}
                  </div>
                )}
                <input
                  type="range"
                  min={0}
                  max={duration || 1}
                  step={0.001}
                  value={currentTime}
                  onChange={(e) => handleScrubberChange(parseFloat(e.target.value))}
                  className={`w-full h-1.5 rounded cursor-pointer z-20 mt-2 ${
                    trimModeOpen ? "accent-white bg-transparent" : "accent-[#009456] bg-[#252525]"
                  }`}
                />
              </div>
              {selectedGaitEventId && (
                <div className="flex items-center gap-1 bg-[#202020] px-2 py-0.5 rounded border border-[#333333] text-[10px]">
                  <button onClick={() => nudgeSelectedGaitEvent(-1)} className="px-1.5 py-0.5 hover:bg-[#333333] rounded text-gray-200 cursor-pointer" title="Nudge marker -1 frame">-1f</button>
                  <button onClick={() => nudgeSelectedGaitEvent(1)} className="px-1.5 py-0.5 hover:bg-[#333333] rounded text-gray-200 cursor-pointer" title="Nudge marker +1 frame">+1f</button>
                  <button onClick={deleteSelectedGaitEvent} className="px-1.5 py-0.5 hover:text-red-400 rounded text-gray-400 cursor-pointer" title="Delete selected marker">✕</button>
                </div>
              )}

              <span className="text-xs font-mono text-gray-400 w-14 text-right">{duration.toFixed(2)}s</span>
            </div>

            {/* Bottom 3-Zone Toolbar */}
            <div className="relative flex items-center justify-between w-full">
              {/* Zone 1 (Left): Settings Cog & Measurement Toolset */}
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setSettingsOpen(true)}
                  className="p-2 rounded bg-[#202020] hover:bg-[#2c2c2c] text-gray-300 hover:text-white border border-[#2e2e2e] cursor-pointer"
                  title="Lab & Camera Settings"
                >
                  <Settings className="w-4 h-4 text-[#009456]" />
                </button>

                <div className="flex items-center gap-1 bg-[#202020] p-1 rounded border border-[#2e2e2e]">
                  <button
                    onClick={() => setActiveTool("angle")}
                    className={`p-1.5 rounded cursor-pointer ${activeTool === "angle" ? "bg-[#009456] text-white" : "text-gray-400 hover:text-white"}`}
                    title="Protractor Angle (Default)"
                  >
                    <Compass className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => setActiveTool("arrow")}
                    className={`p-1.5 rounded cursor-pointer ${activeTool === "arrow" ? "bg-[#009456] text-white" : "text-gray-400 hover:text-white"}`}
                    title="Directed Vector Arrow"
                  >
                    <MoveUpRight className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => setActiveTool("line")}
                    className={`p-1.5 rounded cursor-pointer ${activeTool === "line" ? "bg-[#009456] text-white" : "text-gray-400 hover:text-white"}`}
                    title="Straight Reference Line"
                  >
                    <Minus className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => setActiveTool("freehand")}
                    className={`p-1.5 rounded cursor-pointer ${activeTool === "freehand" ? "bg-[#009456] text-white" : "text-gray-400 hover:text-white"}`}
                    title="Freehand Pen"
                  >
                    <PenTool className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => setActiveTool("text")}
                    className={`p-1.5 rounded cursor-pointer ${activeTool === "text" ? "bg-[#009456] text-white" : "text-gray-400 hover:text-white"}`}
                    title="Clinical Text Observation"
                  >
                    <Type className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => setShowPlumbGrid(!showPlumbGrid)}
                    className={`p-1.5 rounded cursor-pointer ${showPlumbGrid ? "bg-[#009456] text-white" : "text-gray-400 hover:text-white"}`}
                    title="Toggle True Vertical Plumb Line Grid"
                  >
                    <Grid className="w-4 h-4" />
                  </button>
                  <button
                    onClick={handleUndo}
                    className="p-1.5 rounded text-gray-400 hover:text-[#009456] cursor-pointer ml-1"
                    title="Undo (Ctrl + Z)"
                  >
                    <Undo2 className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => {
                      setAnnotationsA([]);
                      setAnnotationsB([]);
                    }}
                    className="p-1.5 rounded text-gray-500 hover:text-red-400 cursor-pointer ml-1"
                    title="Clear All Annotations"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>

                {/* Trial Title Input */}
                <div className="flex items-center gap-2 bg-[#202020] px-3 py-1 rounded border border-[#2e2e2e] ml-1">
                  <span className="text-[10px] text-gray-500 uppercase font-mono">TITLE:</span>
                  {isRenamingActive ? (
                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        autoFocus
                        value={activeClipName}
                        onChange={(e) => setActiveClipName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            commitActiveRename();
                          }
                        }}
                        className="bg-[#121212] text-xs px-2 py-0.5 rounded border border-[#009456] text-white outline-none"
                      />
                      <button onClick={commitActiveRename} className="text-[#009456] cursor-pointer" title="Save title & rename file">
                        <Check className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5 cursor-pointer" onClick={() => setIsRenamingActive(true)}>
                      <span className="text-xs font-bold text-gray-200">{activeClipName}</span>
                      <Edit2 className="w-3 h-3 text-gray-500 hover:text-white" />
                    </div>
                  )}
                </div>
              </div>

              {/* Zone 2 (Centre): Play/Pause Focus */}
              <div className="absolute left-1/2 -translate-x-1/2">
                <button
                  onClick={togglePlayback}
                  className="px-6 py-2 rounded bg-[#009456] text-white font-bold text-xs flex items-center gap-2 cursor-pointer hover:bg-[#007a46] shadow-md transition"
                >
                  {isPlaying ? <Pause className="w-4 h-4 fill-white" /> : <Play className="w-4 h-4 fill-white" />}
                  {isPlaying ? "Pause" : "Play"}
                </button>
              </div>

              {/* Zone 3 (Right): Speeds, Stills, Report, and Dual View */}
              <div className="flex items-center gap-2.5">
                {/* Playback Speeds */}
                <div className="flex items-center gap-1 bg-[#202020] p-1 rounded border border-[#2e2e2e]">
                  {[0.25, 0.5, 1.0].map((rate) => (
                    <button
                      key={rate}
                      onClick={() => handleSpeedChange(rate)}
                      className={`px-2.5 py-1 rounded text-[11px] font-mono cursor-pointer transition ${
                        playbackRate === rate ? "bg-[#009456] text-white font-bold" : "text-gray-400 hover:text-white"
                      }`}
                    >
                      {rate}x
                    </button>
                  ))}
                </div>

                <button
                  onClick={exportSnapshot}
                  className="flex items-center gap-1 px-3 py-1.5 rounded bg-[#252525] hover:bg-[#303030] text-xs text-gray-300 border border-gray-700 cursor-pointer"
                  title="Capture Still with Measurements (Captures Dual View if active)"
                >
                  <SnapshotIcon className="w-3.5 h-3.5 text-[#009456]" /> Still
                </button>

                <button
                  onClick={sendEmailReport}
                  className="flex items-center gap-1 px-3 py-1.5 rounded bg-[#252525] hover:bg-[#303030] text-xs text-gray-300 border border-gray-700 cursor-pointer"
                  title="Copy Report to Clipboard, Save Still, and Open Stills Folder"
                >
                  <Mail className="w-3.5 h-3.5 text-[#009456]" /> Report
                </button>

                <button
                  type="button"
                  onClick={() => setTrimModeOpen((prev) => !prev)}
                  disabled={!activeClipA}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold border transition cursor-pointer disabled:opacity-40 ${
                    trimModeOpen
                      ? "bg-amber-500/20 text-amber-300 border-amber-500/60"
                      : "bg-[#252525] text-gray-300 border-gray-700 hover:bg-[#303030]"
                  }`}
                  title="Trim clip start and end points to fit under 22 MB"
                >
                  <Scissors className="w-3.5 h-3.5 text-amber-400" />
                  {isTrimming ? `Trimming ${trimProgress}%` : "Trim"}
                </button>

                <button
                  onClick={handleRunGaitDetection}
                  disabled={!activeClipA}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold border transition cursor-pointer ${
                    isAnalysingGait
                      ? "bg-amber-600/90 text-white border-amber-500"
                      : activeGaitResult
                      ? "bg-[#009456]/25 text-[#00E676] border-[#009456]"
                      : "bg-[#252525] text-gray-300 border-gray-700 hover:bg-[#303030]"
                  }`}
                  title="Opt-in: Auto-detect camera view, IC/MS/TO gait events, cadence & contact time (Keys: I, M, T to add manually)"
                >
                  <Activity className={`w-3.5 h-3.5 ${isAnalysingGait ? "animate-pulse" : "text-[#009456]"}`} />
                  {isAnalysingGait ? `Scanning ${gaitProgress}% (Cancel)` : "Detect Gait"}
                </button>

                <button
                  onClick={() => {
                    if (!dualMode && recordings.length > 1) {
                      setActiveClipB(recordings[1].url);
                    }
                    setDualMode(!dualMode);
                    setTimeout(syncCanvasDimensions, 50);
                  }}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold border transition cursor-pointer ${
                    dualMode ? "bg-[#009456] text-white border-[#009456]" : "bg-[#252525] text-gray-300 border-gray-700 hover:bg-[#303030]"
                  }`}
                >
                  <Columns className="w-3.5 h-3.5" /> Dual View
                </button>

                {dualMode && (
                  <div className="flex items-center gap-2 bg-[#202020] px-3 py-1 rounded border border-[#2e2e2e]">
                    <span 
                      onDoubleClick={() => setSyncOffset(0)}
                      title="Double-click to reset"
                      className="text-[10px] uppercase font-bold text-gray-400 cursor-pointer hover:text-white"
                    >
                      Sync:
                    </span>
                    <input
                      type="range"
                      min={-2}
                      max={2}
                      step={0.016}
                      value={syncOffset}
                      onDoubleClick={() => setSyncOffset(0)}
                      onChange={(e) => {
                        const off = parseFloat(e.target.value);
                        setSyncOffset(off);
                        if (videoBRef.current && videoARef.current) {
                          videoBRef.current.currentTime = Math.max(0, videoARef.current.currentTime + off);
                        }
                      }}
                      className="w-16 accent-[#009456] h-1 cursor-pointer"
                    />
                    <span className="text-[10px] font-mono text-[#009456] w-8">
                      {syncOffset > 0 ? `+${syncOffset.toFixed(2)}` : syncOffset.toFixed(2)}
                    </span>
                    <button
                      type="button"
                      onClick={handleAutoSyncIC}
                      disabled={isAnalysingGait || !activeClipA || !activeClipB}
                      className="ml-1 px-2 py-0.5 rounded bg-[#009456]/20 hover:bg-[#009456]/35 text-[10px] font-bold text-[#00E676] border border-[#009456]/60 cursor-pointer disabled:opacity-40"
                      title="Auto-sync Left & Right clips to the first same-foot Initial Contact"
                    >
                      {isAnalysingGait ? `${gaitProgress}%` : "Snap IC"}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </footer>

      {/* Floating Clickable Alert Toast */}
      {toastMessage && (
        <div 
          onClick={() => {
            const folder = toastMessage.includes("Still") ? stillsStoragePath : videoStoragePath;
            handleOpenFolder(folder);
          }}
          title="Click to reveal folder in File Explorer"
          className="fixed bottom-16 right-6 bg-[#1a1a1a] hover:bg-[#252525] text-white text-xs px-4 py-2.5 rounded-lg border border-[#009456] shadow-2xl z-50 flex items-center gap-2.5 cursor-pointer transition select-none"
        >
          <div className="w-2 h-2 rounded-full bg-[#009456]" />
          <span>{toastMessage}</span>
          <span className="text-[11px] text-[#009456] underline font-bold ml-1">Open Folder ↗</span>
        </div>
      )}
    </div>
  );
}
