"use client";

import React, { useEffect, useState, useRef } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { signOut } from "next-auth/react";
import { ToastContainer, toast } from "react-toastify";
import "react-toastify/dist/ReactToastify.css";
import {
  Mic,
  MicOff,
  Upload,
  Play,
  Pause,
  Square,
  Download,
  LogOut,
  AudioLines,
  Trash2,
  Volume2,
  VolumeX,
  Radio,
  UserRound,
} from "lucide-react";
import ApiService from "../services/apiService";

interface TimingBreakdown {
  asr_queue_wait: number;
  preprocessing: number;
  asr: number;
  translation_queue_wait: number;
  translation: number;
  tts_queue_wait: number;
  tts: number;
  total: number;
}

interface LogEntry {
  id: number;
  chunkId: string;
  time: string;
  date: string;
  transcription: string;
  translation: string;
  chunkDuration: string;
  processingTime: string;
  timingBreakdown?: TimingBreakdown;
  isPauseEvent?: boolean;
  sourceLang: "hi" | "en" | "hi-ml";
  ttsAudioCache?: string;
}

type PipelineLang = "hi" | "en" | "hi-ml";
type VoiceMode = "default" | "sample" | "live";

const VOICE_MODE_LABELS: Record<VoiceMode, string> = {
  default: "Default Voice",
  sample: "Custom Sample",
  live: "Live Voice",
};

const writeWavString = (view: DataView, offset: number, str: string) => {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
};

const createWavBuffer = (
  samples: Int16Array,
  sampleRate: number
): ArrayBuffer => {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = samples.length * (bitsPerSample / 8);
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeWavString(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeWavString(view, 8, "WAVE");
  writeWavString(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeWavString(view, 36, "data");
  view.setUint32(40, dataSize, true);

  const int16View = new Int16Array(buffer, 44);
  int16View.set(samples);

  return buffer;
};

const arrayBufferToBase64 = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
};

const LANG_LABELS: Record<string, string> = {
  hi: "Hindi",
  en: "English",
  "hi-ml": "Hindi→Mal",
};

const TARGET_LABELS: Record<string, string> = {
  hi: "Tamil",
  en: "Tamil",
  "hi-ml": "Malayalam",
};

const Dashboard = () => {
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [started, setStarted] = useState(false);
  const [inputMethod, setInputMethod] = useState<"mic" | "file">("mic");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [micPaused, setMicPaused] = useState(false);
  const micPausedRef = useRef(false);
  const [inputLang, setInputLang] = useState<PipelineLang>("hi");
  const inputLangRef = useRef<PipelineLang>("hi");
  const [activeLogTab, setActiveLogTab] = useState<PipelineLang>("hi");
  const [loadingTTS, setLoadingTTS] = useState<Set<number>>(new Set());
  const [playingTTS, setPlayingTTS] = useState<number | null>(null);
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);
  const [audioMuted, setAudioMuted] = useState(false);
  const [hoveredLogId, setHoveredLogId] = useState<number | null>(null);
  const [tooltipPosition, setTooltipPosition] = useState<{ x: number; y: number } | null>(null);
  
  const chunkTimeoutRef = useRef<Map<string, NodeJS.Timeout>>(new Map());
  const chunkStartTimeRef = useRef<Map<string, number>>(new Map());

  const [voiceMode, setVoiceMode] = useState<VoiceMode>("default");
  const voiceModeRef = useRef<VoiceMode>("default");
  const [customSampleBase64, setCustomSampleBase64] = useState<string>("");
  const customSampleBase64Ref = useRef<string>("");
  const [isRecordingSample, setIsRecordingSample] = useState(false);
  const [sampleProgress, setSampleProgress] = useState(0);
  const sampleRecorderRef = useRef<{
    processor: ScriptProcessorNode | null;
    source: MediaStreamAudioSourceNode | null;
    context: AudioContext | null;
    stream: MediaStream | null;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();

  const BUFFER_SIZE = 4096;

  const audioQueueRef = useRef<string[]>([]);
  const isPlayingAudioRef = useRef(false);
  const currentAudioRef = useRef<HTMLAudioElement | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const hindiLogs = logs.filter((l) => l.sourceLang === "hi");
  const englishLogs = logs.filter((l) => l.sourceLang === "en");
  const hindiMalayalamLogs = logs.filter((l) => l.sourceLang === "hi-ml");
  const activeLogs =
    activeLogTab === "hi"
      ? hindiLogs
      : activeLogTab === "en"
      ? englishLogs
      : hindiMalayalamLogs;

  const to12Hour = (timeStr?: string) => {
    const d = new Date();
    if (timeStr && timeStr !== "—") {
      const parts = timeStr.split(":").map(Number);
      if (parts.length >= 2) {
        d.setHours(parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, 0);
      }
    }
    return d.toLocaleTimeString("en-US", {
      hour12: true,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  };

  const notify = (
    message: string,
    type: "info" | "success" | "error" = "info"
  ) => {
    toast[type](message, {
      position: "top-center",
      autoClose: 1500,
      hideProgressBar: true,
      closeOnClick: true,
      pauseOnHover: true,
      draggable: true,
      theme: "light",
    });
  };

  const resetConnection = () => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    if (audioProcessorRef.current) {
      audioProcessorRef.current.disconnect();
      audioProcessorRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (currentAudioRef.current) {
      currentAudioRef.current.pause();
      currentAudioRef.current = null;
    }
    
    // Clear all chunk timeouts
    chunkTimeoutRef.current.forEach((timeout) => clearTimeout(timeout));
    chunkTimeoutRef.current.clear();
    chunkStartTimeRef.current.clear();
    
    audioQueueRef.current = [];
    isPlayingAudioRef.current = false;
    setStarted(false);
    setSelectedFile(null);
    micPausedRef.current = false;
    setMicPaused(false);
    stopSampleRecording();
  };

  const playNextAudio = () => {
    if (isPlayingAudioRef.current || audioQueueRef.current.length === 0) {
      return;
    }

    const audioBase64 = audioQueueRef.current.shift();
    if (!audioBase64) return;

    isPlayingAudioRef.current = true;

    try {
      const audio = new Audio(`data:audio/wav;base64,${audioBase64}`);
      audio.muted = audioMuted;
      currentAudioRef.current = audio;

      audio.onended = () => {
        isPlayingAudioRef.current = false;
        currentAudioRef.current = null;
        playNextAudio();
      };

      audio.onerror = (err) => {
        console.error("Error playing TTS audio:", err);
        isPlayingAudioRef.current = false;
        currentAudioRef.current = null;
        playNextAudio();
      };

      audio.play().catch((err) => {
        console.error("Error starting audio playback:", err);
        isPlayingAudioRef.current = false;
        currentAudioRef.current = null;
        playNextAudio();
      });
    } catch (err) {
      console.error("Error creating audio element:", err);
      isPlayingAudioRef.current = false;
      currentAudioRef.current = null;
      playNextAudio();
    }
  };

  const Float32ArrayToInt16 = (float32Array: Float32Array) => {
    const int16Array = new Int16Array(float32Array.length);
    for (let i = 0; i < float32Array.length; i++) {
      int16Array[i] = Math.min(1, float32Array[i]) * 0x7fff;
    }
    return int16Array.buffer;
  };

  const stopSampleRecording = () => {
    const rec = sampleRecorderRef.current;
    if (rec) {
      rec.processor?.disconnect();
      rec.source?.disconnect();
      rec.context?.close();
      rec.stream?.getTracks().forEach((t) => t.stop());
      sampleRecorderRef.current = null;
    }
    setIsRecordingSample(false);
    setSampleProgress(0);
  };

  const recordVoiceSample = async () => {
    stopSampleRecording();
    setIsRecordingSample(true);
    setSampleProgress(0);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          sampleRate: { ideal: 48000 },
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });

      const audioContext = new (window.AudioContext ||
        (window as any).webkitAudioContext)();
      const source = audioContext.createMediaStreamSource(stream);
      const processor = audioContext.createScriptProcessor(BUFFER_SIZE, 1, 1);

      sampleRecorderRef.current = { processor, source, context: audioContext, stream };

      const sampleChunks: Int16Array[] = [];
      const targetSamples = audioContext.sampleRate * 6;
      let collected = 0;

      processor.onaudioprocess = (event) => {
        if (collected >= targetSamples) return;
        const float32 = event.inputBuffer.getChannelData(0);
        const int16 = new Int16Array(float32.length);
        for (let i = 0; i < float32.length; i++) {
          int16[i] = Math.min(1, float32[i]) * 0x7fff;
        }
        sampleChunks.push(int16);
        collected += int16.length;
        setSampleProgress(Math.min(100, (collected / targetSamples) * 100));

        if (collected >= targetSamples) {
          const totalLength = sampleChunks.reduce((acc, arr) => acc + arr.length, 0);
          const trimmedLength = Math.min(totalLength, targetSamples);
          const merged = new Int16Array(trimmedLength);
          let offset = 0;
          for (const chunk of sampleChunks) {
            const remaining = trimmedLength - offset;
            if (remaining <= 0) break;
            const toCopy = Math.min(chunk.length, remaining);
            merged.set(chunk.subarray(0, toCopy), offset);
            offset += toCopy;
          }

          const wavBuffer = createWavBuffer(merged, audioContext.sampleRate);
          const b64 = arrayBufferToBase64(wavBuffer);
          setCustomSampleBase64(b64);
          customSampleBase64Ref.current = b64;

          processor.disconnect();
          source.disconnect();
          audioContext.close();
          stream.getTracks().forEach((t) => t.stop());
          sampleRecorderRef.current = null;
          setIsRecordingSample(false);
          notify("Voice sample recorded successfully.", "success");
        }
      };

      source.connect(processor);
      processor.connect(audioContext.destination);
    } catch (err) {
      console.error("Error recording voice sample:", err);
      notify("Microphone access denied.", "error");
      setIsRecordingSample(false);
    }
  };

  const startAudioStream = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          sampleRate: { ideal: 48000 },
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
      streamRef.current = stream;

      const audioContext = new (window.AudioContext ||
        (window as any).webkitAudioContext)();
      audioContextRef.current = audioContext;

      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        const configMsg: Record<string, unknown> = {
          type: "config",
          sampleRate: audioContext.sampleRate,
          voiceMode: voiceModeRef.current,
        };
        if (voiceModeRef.current === "sample" && customSampleBase64Ref.current) {
          configMsg.refAudioBase64 = customSampleBase64Ref.current;
        }
        wsRef.current.send(JSON.stringify(configMsg));
      }

      const source = audioContext.createMediaStreamSource(stream);
      const processor = audioContext.createScriptProcessor(BUFFER_SIZE, 1, 1);
      audioProcessorRef.current = processor;

      processor.onaudioprocess = (event) => {
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          if (micPausedRef.current) {
            const silentData = new Int16Array(BUFFER_SIZE);
            wsRef.current.send(silentData.buffer);
          } else {
            const audioData = event.inputBuffer.getChannelData(0);
            const int16Data = Float32ArrayToInt16(audioData);
            wsRef.current.send(int16Data);
          }
        }
      };

      source.connect(processor);
      processor.connect(audioContext.destination);

      notify("Audio streaming started.", "success");
    } catch (err) {
      console.error("Error starting audio stream:", err);
      notify("Microphone access denied.", "error");
    }
  };

  const startFileStream = async () => {
    if (!selectedFile) {
      notify("Please select an audio file first.", "error");
      return;
    }

    try {
      const audioContext = new (window.AudioContext ||
        (window as any).webkitAudioContext)();
      audioContextRef.current = audioContext;

      const arrayBuffer = await selectedFile.arrayBuffer();
      const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);

      const sampleRate = audioBuffer.sampleRate;

      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        const configMsg: Record<string, unknown> = {
          type: "config",
          sampleRate: sampleRate,
          voiceMode: voiceModeRef.current,
        };
        if (voiceModeRef.current === "sample" && customSampleBase64Ref.current) {
          configMsg.refAudioBase64 = customSampleBase64Ref.current;
        }
        wsRef.current.send(JSON.stringify(configMsg));
      }

      const channelData = audioBuffer.getChannelData(0);
      const chunkDuration = BUFFER_SIZE / sampleRate;
      const startTime = audioContext.currentTime;

      const streamChunk = () => {
        const elapsedTime = audioContext.currentTime - startTime;
        const startSample = Math.floor(elapsedTime * sampleRate);

        if (startSample >= channelData.length || !wsRef.current) {
          notify("File streaming completed.", "success");
          resetConnection();
          return;
        }

        const endSample = Math.min(
          startSample + BUFFER_SIZE,
          channelData.length
        );

        if (
          endSample > startSample &&
          wsRef.current.readyState === WebSocket.OPEN
        ) {
          const audioData = channelData.slice(startSample, endSample);
          const int16Data = Float32ArrayToInt16(audioData);
          wsRef.current.send(int16Data);
        }

        setTimeout(streamChunk, chunkDuration * 1000);
      };

      streamChunk();
      notify("File streaming started.", "success");
    } catch (err) {
      console.error("Error streaming audio file:", err);
      notify("Failed to process audio file.", "error");
      resetConnection();
    }
  };

  const connectWebSocket = () => {
    wsRef.current = ApiService.createWebSocket(
      inputLangRef.current,
      () => {
        console.log(`WebSocket connected (${inputLangRef.current}).`);
        if (inputMethod === "mic") {
          startAudioStream();
        } else if (inputMethod === "file") {
          startFileStream();
        }
      },
      (event) => {
        try {
          const message = JSON.parse(event.data);
          if (message.ping) return;

          // Handle backend log messages
          if (message.type === "log") {
            const logPrefix = `[Backend ${message.level.toUpperCase()}]`;
            const logMessage = `${logPrefix} ${message.message}`;
            
            if (message.level === "error") {
              console.error(logMessage);
            } else if (message.level === "warn") {
              console.warn(logMessage);
            } else {
              console.log(logMessage);
            }
            return;
          }

          const { chunk_id, stage, data: receivedData } = message;

          if (chunk_id && stage && receivedData) {
            // Clear timeout for this chunk since we received an update
            const timeout = chunkTimeoutRef.current.get(chunk_id);
            if (timeout) {
              clearTimeout(timeout);
              chunkTimeoutRef.current.delete(chunk_id);
            }

            if (stage === "asr") {
              const lang = inputLangRef.current;
              const logEntry: LogEntry = {
                id: Date.now(),
                chunkId: chunk_id,
                time: to12Hour(receivedData.time),
                date: receivedData.date || new Date().toLocaleDateString(),
                transcription: receivedData.transcription || "",
                translation: "",
                chunkDuration: receivedData.chunk_duration
                  ? `${receivedData.chunk_duration}s`
                  : "—",
                processingTime: "—",
                sourceLang: lang,
              };
              setLogs((prev) => [logEntry, ...prev]);
              
              // Start tracking this chunk for timeout
              chunkStartTimeRef.current.set(chunk_id, Date.now());
              const timeoutId = setTimeout(() => {
                const elapsed = (Date.now() - (chunkStartTimeRef.current.get(chunk_id) || Date.now())) / 1000;
                console.warn(`⚠️ TIMEOUT WARNING: Chunk ${chunk_id.substring(0, 8)} has been processing for ${elapsed.toFixed(1)}s without completion`);
                notify(`Processing timeout: Chunk taking longer than expected (${elapsed.toFixed(0)}s)`, "error");
              }, 20000);
              chunkTimeoutRef.current.set(chunk_id, timeoutId);
              
            } else if (stage === "translation") {
              setLogs((prev) =>
                prev.map((log) =>
                  log.chunkId === chunk_id
                    ? { ...log, translation: receivedData.translation || "" }
                    : log
                )
              );
            } else if (stage === "tts") {
              // Clear timeout and tracking when TTS completes (final stage)
              chunkStartTimeRef.current.delete(chunk_id);
              
              setLogs((prev) =>
                prev.map((log) =>
                  log.chunkId === chunk_id
                    ? {
                        ...log,
                        processingTime: receivedData.processing_time
                          ? `${receivedData.processing_time}s`
                          : log.processingTime,
                        timingBreakdown: receivedData.timing_breakdown || undefined,
                      }
                    : log
                )
              );
              if (receivedData.tts_audio) {
                audioQueueRef.current.push(receivedData.tts_audio);
                playNextAudio();
              }
            }
          }
        } catch (error) {
          console.error("Error parsing WebSocket data:", error);
        }
      },
      (error) => {
        console.error("WebSocket error:", error);
        notify("WebSocket connection error.", "error");
      },
      () => {
        console.log("WebSocket connection closed.");
        notify("Connection terminated.", "info");
      }
    );
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (!file.type.startsWith("audio/")) {
        notify("Please select an audio file.", "error");
        return;
      }
      setSelectedFile(file);
      notify(`File selected: ${file.name}`, "success");
    }
  };

  const startStreaming = () => {
    if (inputMethod === "file" && !selectedFile) {
      notify("Please select an audio file first.", "error");
      return;
    }
    setActiveLogTab(inputLangRef.current);
    setStarted(true);
  };

  const handleCancel = () => {
    if (started) {
      resetConnection();
    }
    if (isRecordingSample) {
      stopSampleRecording();
      notify("Voice sample recording cancelled.", "info");
    }
    setSelectedFile(null);
  };

  const toggleMicPause = () => {
    const newPaused = !micPausedRef.current;
    micPausedRef.current = newPaused;
    setMicPaused(newPaused);

    const logEntry: LogEntry = {
      id: Date.now(),
      chunkId: `pause-${Date.now()}`,
      time: to12Hour(new Date().toTimeString().split(" ")[0]),
      date: new Date().toLocaleDateString(),
      transcription: newPaused ? "Microphone Paused" : "Microphone Resumed",
      translation: "",
      chunkDuration: "—",
      processingTime: "—",
      isPauseEvent: true,
      sourceLang: inputLangRef.current,
    };
    setLogs((prev) => [logEntry, ...prev]);
  };

  const clearLogs = (lang: PipelineLang) => {
    if (playingTTS !== null) {
      handleStopTTS();
    }
    setLogs((prev) => prev.filter((log) => log.sourceLang !== lang));
    notify(`${LANG_LABELS[lang]} logs cleared.`, "success");
  };

  const downloadCSV = (lang: PipelineLang) => {
    const logsToExport =
      lang === "hi" ? hindiLogs : lang === "en" ? englishLogs : hindiMalayalamLogs;
    if (logsToExport.length === 0) {
      notify(`No ${LANG_LABELS[lang]} logs to export.`, "info");
      return;
    }

    const headers = [
      "#",
      "Time",
      "Date",
      "Transcription",
      `Translation (${TARGET_LABELS[lang]})`,
      "Audio Duration",
      "Total Latency",
      "ASR Queue Wait",
      "Preprocessing",
      "ASR",
      "Translation Queue Wait",
      "Translation Time",
      "TTS Queue Wait",
      "TTS",
      "Total Queue Wait",
    ];

    const rows = logsToExport.map((log, index) => {
      const b = log.timingBreakdown;
      return [
        logsToExport.length - index,
        log.time,
        log.date,
        `"${(log.transcription || "").replace(/"/g, '""')}"`,
        `"${(log.translation || "").replace(/"/g, '""')}"`,
        log.chunkDuration,
        b ? `${b.total.toFixed(3)}s` : log.processingTime,
        b ? `${b.asr_queue_wait.toFixed(3)}s` : "—",
        b ? `${b.preprocessing.toFixed(3)}s` : "—",
        b ? `${b.asr.toFixed(3)}s` : "—",
        b ? `${b.translation_queue_wait.toFixed(3)}s` : "—",
        b ? `${b.translation.toFixed(3)}s` : "—",
        b ? `${b.tts_queue_wait.toFixed(3)}s` : "—",
        b ? `${b.tts.toFixed(3)}s` : "—",
        b ? `${(b.asr_queue_wait + b.translation_queue_wait + b.tts_queue_wait).toFixed(3)}s` : "—",
      ];
    });

    const csvContent = [
      headers.join(","),
      ...rows.map((r) => r.join(",")),
    ].join("\n");

    const blob = new Blob(["\uFEFF" + csvContent], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${LANG_LABELS[lang]}_translation_logs_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    notify(`${LANG_LABELS[lang]} logs exported.`, "success");
  };

  const fetchTTSAudio = async (logEntry: LogEntry): Promise<string | null> => {
    if (!logEntry.translation || logEntry.isPauseEvent) {
      notify("No translation available for TTS.", "error");
      return null;
    }

    if (logEntry.ttsAudioCache) {
      return logEntry.ttsAudioCache;
    }

    setLoadingTTS((prev) => new Set(prev).add(logEntry.id));

    try {
      const data = await ApiService.textToSpeech(logEntry.translation, "hi");

      if (data.success && data.audio_base64) {
        setLogs((prevLogs) =>
          prevLogs.map((log) =>
            log.id === logEntry.id
              ? { ...log, ttsAudioCache: data.audio_base64 }
              : log
          )
        );
        return data.audio_base64;
      } else {
        notify("Failed to generate TTS audio.", "error");
        return null;
      }
    } catch (error) {
      console.error("TTS Error:", error);
      notify("Error generating TTS audio.", "error");
      return null;
    } finally {
      setLoadingTTS((prev) => {
        const newSet = new Set(prev);
        newSet.delete(logEntry.id);
        return newSet;
      });
    }
  };

  const handlePlayTTS = async (logEntry: LogEntry) => {
    if (ttsAudioRef.current) {
      ttsAudioRef.current.pause();
      ttsAudioRef.current = null;
      setPlayingTTS(null);
    }

    const audioBase64 = await fetchTTSAudio(logEntry);
    if (!audioBase64) return;

    try {
      const audio = new Audio(`data:audio/wav;base64,${audioBase64}`);
      ttsAudioRef.current = audio;
      setPlayingTTS(logEntry.id);

      audio.onended = () => {
        ttsAudioRef.current = null;
        setPlayingTTS(null);
      };

      audio.onerror = (err) => {
        console.error("Error playing TTS audio:", err);
        notify("Error playing audio.", "error");
        ttsAudioRef.current = null;
        setPlayingTTS(null);
      };

      await audio.play();
    } catch (err) {
      console.error("Error starting audio playback:", err);
      notify("Error playing audio.", "error");
      ttsAudioRef.current = null;
      setPlayingTTS(null);
    }
  };

  const handleStopTTS = () => {
    if (ttsAudioRef.current) {
      ttsAudioRef.current.pause();
      ttsAudioRef.current = null;
    }
    setPlayingTTS(null);
  };

  const handleDownloadTTS = async (logEntry: LogEntry) => {
    const audioBase64 = await fetchTTSAudio(logEntry);
    if (!audioBase64) return;

    try {
      const byteCharacters = atob(audioBase64);
      const byteNumbers = new Array(byteCharacters.length);
      for (let i = 0; i < byteCharacters.length; i++) {
        byteNumbers[i] = byteCharacters.charCodeAt(i);
      }
      const byteArray = new Uint8Array(byteNumbers);
      const blob = new Blob([byteArray], { type: "audio/wav" });

      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `tts_${logEntry.id}_${new Date().toISOString().slice(0, 19).replace(/:/g, "-")}.wav`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      notify("Audio downloaded successfully.", "success");
    } catch (error) {
      console.error("Download Error:", error);
      notify("Error downloading audio.", "error");
    }
  };

  useEffect(() => {
    if (started) {
      connectWebSocket();
      return () => resetConnection();
    }
  }, [started]);

  useEffect(() => {
    if (currentAudioRef.current) {
      currentAudioRef.current.muted = audioMuted;
    }
  }, [audioMuted]);

  const handleLogout = () => {
    localStorage.removeItem("sabhaType");
    signOut({ callbackUrl: "/login" });
  };

  const canBeginStreaming =
    !started &&
    (inputMethod === "mic" || selectedFile !== null) &&
    (voiceMode !== "sample" || customSampleBase64 !== "");

  return (
    <div className="min-h-screen bg-gray-50 font-[family-name:var(--font-geist-sans)]">
      <ToastContainer />

      {/* Header */}
      <header className="h-14 border-b border-gray-200 bg-white flex items-center justify-between px-3 sm:px-5">
        <div className="flex items-center gap-2 sm:gap-4">
          <div className="flex items-center gap-2 sm:gap-3">
            <img
              src="/pravartak-logo.png"
              alt="Pravartak Logo"
              className="h-6 sm:h-8 w-auto object-contain"
            />  
             <img
              src="/BharatGen-Logo.png"
              alt="BharatGen Logo"
              className="h-6 sm:h-8 w-auto object-contain"
            />
          </div>
          <div className="h-6 w-px bg-gray-200 hidden sm:block" />
          <span className="text-xs sm:text-[15px] font-semibold text-gray-900 tracking-tight hidden sm:inline">
            S2S Translation
          </span>
          {started && (
            <span className="flex items-center gap-1.5 text-[10px] sm:text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 sm:px-2.5 py-0.5 rounded-md uppercase tracking-wide">
              <span className="relative flex h-1.5 w-1.5">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-emerald-500" />
              </span>
              Live
            </span>
          )}
        </div>
        <button
          onClick={handleLogout}
          className="flex items-center gap-1.5 px-2 sm:px-3 py-1.5 text-xs text-gray-500 hover:text-gray-800 hover:bg-gray-100 rounded-md transition-colors"
          title="Logout"
        >
          <LogOut className="h-4 w-4" />
          <span className="hidden sm:inline">Logout</span>
        </button>
      </header>

      {/* Configuration */}
      <div className="px-3 sm:px-5 pt-3 sm:pt-5">
        <div className="bg-white border border-gray-200 rounded-lg">
          <div className="px-3 sm:px-5 py-3 sm:py-4 border-b border-gray-100">
            <h2 className="text-sm font-semibold text-gray-900">
              Configuration
            </h2>
          </div>

          <div className="p-3 sm:p-5">
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-6">
              {/* Source Language */}
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-2.5">
                  Source Language
                </label>
                <div className="flex w-full rounded-lg border border-gray-200 p-1 bg-gray-50">
                  {([
                    { key: "hi" as PipelineLang, label: "Hindi → Tamil" },
                    { key: "en" as PipelineLang, label: "English → Tamil" },
                    { key: "hi-ml" as PipelineLang, label: "Hindi → Malayalam" },
                  ]).map((opt) => (
                    <button
                      key={opt.key}
                      onClick={() => {
                        if (!started) {
                          setInputLang(opt.key);
                          inputLangRef.current = opt.key;
                        }
                      }}
                      disabled={started}
                      className={`flex-1 px-2 sm:px-4 py-2 text-[11px] sm:text-xs font-medium rounded-md transition-all ${
                        inputLang === opt.key
                          ? "bg-[#05539c] text-white"
                          : "text-gray-500 hover:text-gray-700"
                      } disabled:opacity-50 disabled:cursor-not-allowed`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Input Method */}
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-2.5">
                  Input Method
                </label>
                <div className="flex w-full rounded-lg border border-gray-200 p-1 bg-gray-50">
                  <button
                    onClick={() => {
                      if (!started) {
                        setInputMethod("mic");
                        setSelectedFile(null);
                      }
                    }}
                    disabled={started}
                    className={`flex-1 flex items-center justify-center gap-1 sm:gap-1.5 px-2 sm:px-4 py-2 text-[11px] sm:text-xs font-medium rounded-md transition-all ${
                      inputMethod === "mic"
                        ? "bg-[#05539c] text-white"
                        : "text-gray-500 hover:text-gray-700"
                    } disabled:opacity-50 disabled:cursor-not-allowed`}
                  >
                    <Mic className="h-3 sm:h-3.5 w-3 sm:w-3.5" />
                    <span className="hidden sm:inline">Microphone</span>
                    <span className="sm:hidden">Mic</span>
                  </button>
                  <button
                    onClick={() => {
                      if (!started) setInputMethod("file");
                    }}
                    disabled={started}
                    className={`flex-1 flex items-center justify-center gap-1 sm:gap-1.5 px-2 sm:px-4 py-2 text-[11px] sm:text-xs font-medium rounded-md transition-all ${
                      inputMethod === "file"
                        ? "bg-[#05539c] text-white"
                        : "text-gray-500 hover:text-gray-700"
                    } disabled:opacity-50 disabled:cursor-not-allowed`}
                  >
                    <Upload className="h-3 sm:h-3.5 w-3 sm:w-3.5" />
                    <span className="hidden sm:inline">Upload File</span>
                    <span className="sm:hidden">File</span>
                  </button>
                </div>
              </div>

              {/* Voice Mode */}
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-2.5">
                  Voice Mode
                </label>
                <div className="flex w-full rounded-lg border border-gray-200 p-1 bg-gray-50">
                  {([
                    { key: "default" as VoiceMode, label: "Default", icon: UserRound },
                    { key: "sample" as VoiceMode, label: "Sample", icon: Mic },
                    { key: "live" as VoiceMode, label: "Live", icon: Radio },
                  ]).map((opt) => (
                    <button
                      key={opt.key}
                      onClick={() => {
                        if (!started) {
                          setVoiceMode(opt.key);
                          voiceModeRef.current = opt.key;
                        }
                      }}
                      disabled={started}
                      className={`flex-1 flex items-center justify-center gap-1 sm:gap-1.5 px-2 sm:px-4 py-2 text-[11px] sm:text-xs font-medium rounded-md transition-all ${
                        voiceMode === opt.key
                          ? "bg-[#05539c] text-white"
                          : "text-gray-500 hover:text-gray-700"
                      } disabled:opacity-50 disabled:cursor-not-allowed`}
                    >
                      <opt.icon className="h-3 sm:h-3.5 w-3 sm:w-3.5" />
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* File Upload Area */}
            {inputMethod === "file" && !started && (
              <div className="mt-5">
                <div
                  onClick={() => fileInputRef.current?.click()}
                  className="border border-dashed border-gray-300 rounded-lg py-8 text-center cursor-pointer hover:border-gray-400 hover:bg-gray-50 transition-colors"
                >
                  {selectedFile ? (
                    <p className="text-xs text-gray-700 font-medium">
                      {selectedFile.name}
                    </p>
                  ) : (
                    <div className="flex flex-col items-center gap-1.5">
                      <Upload className="h-5 w-5 text-gray-400" />
                      <p className="text-xs text-gray-400">
                        Click to select an audio file
                      </p>
                    </div>
                  )}
                </div>
                <input
                  type="file"
                  ref={fileInputRef}
                  onChange={handleFileChange}
                  accept="audio/*"
                  className="hidden"
                />
              </div>
            )}

            {/* Voice Sample Recording */}
            {voiceMode === "sample" && !started && (
              <div className="mt-5">
                {isRecordingSample ? (
                  <div className="p-4 border border-blue-200 bg-blue-50/60 rounded-lg">
                    <div className="flex items-center justify-between mb-2.5">
                      <div className="flex items-center gap-2">
                        <span className="relative flex h-2 w-2">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75" />
                          <span className="relative inline-flex rounded-full h-2 w-2 bg-red-500" />
                        </span>
                        <span className="text-xs font-medium text-blue-800">
                          Recording voice sample...
                        </span>
                      </div>
                      <span className="text-xs font-mono tabular-nums text-blue-600">
                        {Math.max(0, Math.ceil((1 - sampleProgress / 100) * 6))}s
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-blue-200 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-[#05539c] rounded-full transition-all duration-300"
                        style={{ width: `${sampleProgress}%` }}
                      />
                    </div>
                    <p className="text-[10px] text-blue-500 mt-2">
                      Speak clearly for 6 seconds to capture your voice.
                    </p>
                  </div>
                ) : customSampleBase64 ? (
                  <div className="flex items-center gap-3 p-3 border border-emerald-200 bg-emerald-50/60 rounded-lg">
                    <div className="flex items-center gap-2 flex-1">
                      <div className="h-2 w-2 rounded-full bg-emerald-500" />
                      <span className="text-xs font-medium text-emerald-700">
                        Voice sample ready (6s)
                      </span>
                    </div>
                    <button
                      onClick={recordVoiceSample}
                      className="flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-medium text-gray-600 hover:text-gray-900 border border-gray-200 rounded-lg hover:bg-white transition-colors"
                    >
                      <Mic className="h-3 w-3" />
                      Re-record
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={recordVoiceSample}
                    className="w-full flex items-center justify-center gap-2 py-3 border border-dashed border-gray-300 rounded-lg text-xs font-medium text-gray-500 hover:text-gray-700 hover:border-gray-400 hover:bg-gray-50 transition-colors"
                  >
                    <Mic className="h-4 w-4" />
                    Record 6s Voice Sample
                  </button>
                )}
              </div>
            )}

            {/* Actions */}
            <div className="flex items-center gap-2 sm:gap-3 mt-4 sm:mt-5 pt-3 sm:pt-4 border-t border-gray-100">
              <button
                onClick={handleCancel}
                className="flex-1 sm:flex-none px-3 sm:px-4 py-2 text-xs font-medium text-gray-600 hover:text-gray-900 border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={startStreaming}
                disabled={!canBeginStreaming}
                className={`flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-4 sm:px-5 py-2 rounded-lg text-xs font-semibold transition-all ${
                  canBeginStreaming
                    ? "bg-[#05539c] text-white hover:bg-[#043d7a]"
                    : "bg-gray-100 text-gray-400 cursor-not-allowed"
                }`}
              >
                <Play className="h-3.5 w-3.5" />
                Begin Streaming
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Translation Logs */}
      <div className="px-3 sm:px-5 pt-3 sm:pt-5 pb-24">
        {/* Tab bar + download */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 mb-3">
          <div className="inline-flex rounded-lg border border-gray-200 p-1 bg-gray-50">
            {([
              { key: "hi" as PipelineLang, label: "Hindi→Ta", count: hindiLogs.length },
              { key: "en" as PipelineLang, label: "English→Ta", count: englishLogs.length },
              { key: "hi-ml" as PipelineLang, label: "Hindi→Ml", count: hindiMalayalamLogs.length },
            ]).map((tab) => (
              <button
                key={tab.key}
                onClick={() => setActiveLogTab(tab.key)}
                className={`px-3 sm:px-4 py-1.5 text-xs font-medium rounded-md transition-all ${
                  activeLogTab === tab.key
                    ? "bg-white text-gray-900 "
                    : "text-gray-500 hover:text-gray-700"
                }`}
              >
                {tab.label}
                <span className="ml-1.5 font-mono text-[10px] opacity-60 tabular-nums">
                  {tab.count}
                </span>
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <button
              onClick={() => setAudioMuted(!audioMuted)}
              className={`flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-medium border rounded-lg transition-colors ${
                audioMuted
                  ? "text-red-600 hover:text-red-700 border-red-200 hover:bg-red-50"
                  : "text-gray-600 hover:text-gray-900 border-gray-200 hover:bg-gray-50"
              }`}
              title={audioMuted ? "Unmute Audio" : "Mute Audio"}
            >
              {audioMuted ? (
                <VolumeX className="h-3.5 w-3.5" />
              ) : (
                <Volume2 className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">{audioMuted ? "Unmute" : "Mute"}</span>
            </button>
            <div className="h-4 w-px bg-gray-200 hidden sm:block" />
            {([
              { key: "hi" as PipelineLang, label: "Hi→Ta", logs: hindiLogs },
              { key: "en" as PipelineLang, label: "En→Ta", logs: englishLogs },
              { key: "hi-ml" as PipelineLang, label: "Hi→Ml", logs: hindiMalayalamLogs },
            ]).map((btn) => (
              <button
                key={btn.key}
                onClick={() => downloadCSV(btn.key)}
                disabled={btn.logs.length === 0}
                className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-medium text-gray-600 hover:text-gray-900 border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-gray-600"
                title={`Download ${LANG_LABELS[btn.key]} logs as CSV`}
              >
                <Download className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{btn.label} CSV</span>
                <span className="sm:hidden">{btn.label}</span>
              </button>
            ))}
            <div className="h-4 w-px bg-gray-200 hidden sm:block" />
            <button
              onClick={() => clearLogs(activeLogTab)}
              disabled={activeLogs.length === 0}
              className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-medium text-red-500 hover:text-red-700 border border-red-200 rounded-lg hover:bg-red-50 transition-colors disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-red-500"
              title={`Clear ${LANG_LABELS[activeLogTab]} logs`}
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Clear Logs</span>
              <span className="sm:hidden">Clear</span>
            </button>
          </div>
        </div>

        {/* Table */}
        <div className="border border-gray-200 rounded-lg bg-white overflow-hidden">
          <div className="overflow-auto max-h-[calc(100vh-400px)]">
            <table className="w-full text-[11px] sm:text-xs">
              <thead className="sticky top-0 bg-gray-50/95 backdrop-blur-sm z-10 border-b border-gray-200">
                <tr>
                  <th className="px-2 sm:px-3 py-2 sm:py-2.5 text-left font-medium text-gray-500 w-8 sm:w-10">
                    #
                  </th>
                  <th className="px-2 sm:px-3 py-2 sm:py-2.5 text-left font-medium text-gray-500 w-20 sm:w-28">
                    Time
                  </th>
                  <th className="px-2 sm:px-3 py-2 sm:py-2.5 text-left font-medium text-gray-500">
                    <span className="hidden sm:inline">Transcription ({LANG_LABELS[activeLogTab]})</span>
                    <span className="sm:hidden">Trans.</span>
                  </th>
                  <th className="px-2 sm:px-3 py-2 sm:py-2.5 text-left font-medium text-gray-500 hidden md:table-cell">
                    Translation ({TARGET_LABELS[activeLogTab]})
                  </th>
                  <th className="px-2 sm:px-3 py-2 sm:py-2.5 text-right font-medium text-gray-500 w-16 sm:w-28 hidden lg:table-cell">
                    Duration
                  </th>
                  <th className="px-2 sm:px-3 py-2 sm:py-2.5 text-right font-medium text-gray-500 w-24 sm:w-40">
                    <span className="hidden sm:inline">Pipeline Latency</span>
                    <span className="sm:hidden">Latency</span>
                  </th>
                  <th className="px-2 sm:px-3 py-2 sm:py-2.5 text-center font-medium text-gray-500 w-20 sm:w-24">
                    <span className="hidden sm:inline">TTS</span>
                    <span className="sm:hidden">Audio</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {activeLogs.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-3 py-12 sm:py-20 text-center text-gray-400"
                    >
                      <div className="flex flex-col items-center gap-2">
                        <AudioLines className="h-6 sm:h-8 w-6 sm:w-8 text-gray-200" />
                        <p className="text-[11px] sm:text-xs">
                          No {LANG_LABELS[activeLogTab]} logs yet.
                          <br />
                          <span className="text-gray-300">
                            Start streaming to see results here.
                          </span>
                        </p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  activeLogs.map((log, index) => (
                    <tr
                      key={log.id}
                      className={`${
                        log.isPauseEvent
                          ? "bg-amber-50/60"
                          : "hover:bg-gray-50/80"
                      }`}
                    >
                      <td className="px-2 sm:px-3 py-2 sm:py-2.5 text-gray-400 font-mono tabular-nums text-[10px] sm:text-xs">
                        {activeLogs.length - index}
                      </td>
                      <td className="px-2 sm:px-3 py-2 sm:py-2.5 text-gray-500 font-mono tabular-nums whitespace-nowrap text-[10px] sm:text-xs">
                        {log.time}
                      </td>
                      <td className="px-2 sm:px-3 py-2 sm:py-2.5">
                        {log.isPauseEvent ? (
                          <span className="inline-flex items-center gap-1 sm:gap-1.5 text-amber-700 italic text-[10px] sm:text-[11px]">
                            {log.transcription.includes("Paused") ? (
                              <MicOff className="h-2.5 sm:h-3 w-2.5 sm:w-3" />
                            ) : (
                              <Mic className="h-2.5 sm:h-3 w-2.5 sm:w-3" />
                            )}
                            <span className="hidden sm:inline">{log.transcription}</span>
                            <span className="sm:hidden">{log.transcription.includes("Paused") ? "Paused" : "Resumed"}</span>
                          </span>
                        ) : (
                          <span className="text-gray-800 line-clamp-2 sm:line-clamp-none">
                            {log.transcription || (
                              <span className="text-gray-300">—</span>
                            )}
                          </span>
                        )}
                      </td>
                      <td className="px-2 sm:px-3 py-2 sm:py-2.5 text-gray-800 hidden md:table-cell">
                        {log.isPauseEvent ? (
                          <span className="text-gray-300">—</span>
                        ) : (
                          log.translation || (
                            <span className="text-gray-300">—</span>
                          )
                        )}
                      </td>
                      <td className="px-2 sm:px-3 py-2 sm:py-2.5 text-right font-mono tabular-nums text-gray-500 text-[10px] sm:text-xs hidden lg:table-cell">
                        {log.chunkDuration}
                      </td>
                      <td className="px-2 sm:px-3 py-2 sm:py-2.5 text-right">
                        {log.isPauseEvent ? (
                          <span className="text-gray-300">—</span>
                        ) : log.timingBreakdown ? (
                          <div
                            className="relative inline-flex flex-col items-end gap-1 cursor-pointer"
                            onMouseEnter={(e) => {
                              const rect = e.currentTarget.getBoundingClientRect();
                              setTooltipPosition({
                                x: Math.min(window.innerWidth - 280, rect.right - 256),
                                y: rect.bottom + 8,
                              });
                              setHoveredLogId(log.id);
                            }}
                            onMouseLeave={() => {
                              setHoveredLogId(null);
                              setTooltipPosition(null);
                            }}
                          >
                            <span
                              className={`font-mono tabular-nums text-[10px] sm:text-xs font-semibold ${
                                log.timingBreakdown.total > 10
                                  ? "text-red-600"
                                  : log.timingBreakdown.total > 5
                                  ? "text-amber-600"
                                  : log.timingBreakdown.total > 3
                                  ? "text-yellow-600"
                                  : "text-emerald-600"
                              }`}
                            >
                              {log.timingBreakdown.total.toFixed(2)}s
                            </span>
                            {/* Stacked bar */}
                            <div className="w-16 sm:w-24 h-1.5 rounded-full overflow-hidden bg-gray-100 flex">
                              {[
                                { val: log.timingBreakdown.asr_queue_wait, cls: "bg-slate-300" },
                                { val: log.timingBreakdown.preprocessing, cls: "bg-sky-400" },
                                { val: log.timingBreakdown.asr, cls: "bg-blue-500" },
                                { val: log.timingBreakdown.translation_queue_wait, cls: "bg-slate-300" },
                                { val: log.timingBreakdown.translation, cls: "bg-violet-500" },
                                { val: log.timingBreakdown.tts_queue_wait, cls: "bg-slate-300" },
                                { val: log.timingBreakdown.tts, cls: "bg-rose-500" },
                              ].map((seg, i) => {
                                const pct = log.timingBreakdown!.total > 0
                                  ? (seg.val / log.timingBreakdown!.total) * 100
                                  : 0;
                                return pct > 0 ? (
                                  <div
                                    key={i}
                                    className={`${seg.cls} h-full`}
                                    style={{ width: `${pct}%` }}
                                  />
                                ) : null;
                              })}
                            </div>
                          </div>
                        ) : (
                          <span
                            className={`font-mono tabular-nums text-[10px] sm:text-xs ${
                              parseFloat(log.processingTime) > 10
                                ? "text-red-600"
                                : parseFloat(log.processingTime) > 5
                                ? "text-amber-600"
                                : "text-gray-500"
                            }`}
                          >
                            {log.processingTime}
                          </span>
                        )}
                      </td>
                      <td className="px-2 sm:px-3 py-2 sm:py-2.5">
                        {log.isPauseEvent || !log.translation ? (
                          <div className="flex items-center justify-center gap-1">
                            <span className="text-gray-300 text-[10px]">—</span>
                          </div>
                        ) : (
                          <div className="flex items-center justify-center gap-1">
                            {playingTTS === log.id ? (
                              <button
                                onClick={handleStopTTS}
                                className="p-1 sm:p-1.5 text-red-500 hover:text-red-700 hover:bg-red-50 rounded transition-colors"
                                title="Stop TTS Audio"
                              >
                                <Square className="h-3 w-3 sm:h-3.5 sm:w-3.5 fill-current" />
                              </button>
                            ) : (
                              <button
                                onClick={() => handlePlayTTS(log)}
                                disabled={
                                  loadingTTS.has(log.id) ||
                                  (started && !micPaused)
                                }
                                className="p-1 sm:p-1.5 text-gray-600 hover:text-[#05539c] hover:bg-gray-100 rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                title={
                                  started && !micPaused
                                    ? "Pause microphone to play TTS"
                                    : "Play TTS Audio"
                                }
                              >
                                {loadingTTS.has(log.id) ? (
                                  <div className="h-3 w-3 sm:h-3.5 sm:w-3.5 border-2 border-gray-300 border-t-[#05539c] rounded-full animate-spin" />
                                ) : (
                                  <Play className="h-3 w-3 sm:h-3.5 sm:w-3.5" />
                                )}
                              </button>
                            )}
                            <button
                              onClick={() => handleDownloadTTS(log)}
                              disabled={
                                loadingTTS.has(log.id) || 
                                (started && !micPaused)
                              }
                              className="p-1 sm:p-1.5 text-gray-600 hover:text-[#05539c] hover:bg-gray-100 rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                              title={
                                started && !micPaused
                                  ? "Pause microphone to download TTS"
                                  : "Download TTS Audio"
                              }
                            >
                              {loadingTTS.has(log.id) ? (
                                <div className="h-3 w-3 sm:h-3.5 sm:w-3.5 border-2 border-gray-300 border-t-[#05539c] rounded-full animate-spin" />
                              ) : (
                                <Download className="h-3 w-3 sm:h-3.5 sm:w-3.5" />
                              )}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Floating Mic Pause Button */}
      {started && inputMethod === "mic" && (
        <div className="fixed bottom-4 sm:bottom-6 left-1/2 -translate-x-1/2 z-50">
          <button
            onClick={toggleMicPause}
            className={`flex items-center gap-1.5 sm:gap-2 px-4 sm:px-5 py-2 sm:py-2.5 rounded-lg text-white text-[11px] sm:text-xs font-semibold transition-all ${
              micPaused
                ? "bg-emerald-600 hover:bg-emerald-700"
                : "bg-amber-500 hover:bg-amber-600"
            }`}
            title={micPaused ? "Resume Microphone" : "Pause Microphone"}
          >
            {micPaused ? (
              <>
                <Mic className="h-3.5 sm:h-4 w-3.5 sm:w-4" />
                <span>Resume Mic</span>
              </>
            ) : (
              <>
                <MicOff className="h-3.5 sm:h-4 w-3.5 sm:w-4" />
                <span>Pause Mic</span>
              </>
            )}
          </button>
        </div>
      )}

      {/* Timing Breakdown Tooltip Portal */}
      {hoveredLogId !== null && tooltipPosition && typeof window !== "undefined" && (() => {
        const hoveredLog = logs.find(l => l.id === hoveredLogId);
        if (!hoveredLog?.timingBreakdown) return null;
        
        return createPortal(
          <div
            className="fixed z-[9999] bg-white border border-gray-200 rounded-xl shadow-2xl p-3.5 w-64 text-left pointer-events-none"
            style={{
              left: `${tooltipPosition.x}px`,
              top: `${tooltipPosition.y}px`,
            }}
          >
            <p className="text-[10px] font-bold text-gray-900 mb-2.5 uppercase tracking-wider">
              Pipeline Breakdown
            </p>
            <div className="space-y-1.5">
              {[
                { label: "ASR Queue Wait", val: hoveredLog.timingBreakdown.asr_queue_wait, color: "bg-slate-400" },
                { label: "Preprocessing", val: hoveredLog.timingBreakdown.preprocessing, color: "bg-sky-400" },
                { label: "ASR (Speech→Text)", val: hoveredLog.timingBreakdown.asr, color: "bg-blue-500" },
                { label: "Translation Queue Wait", val: hoveredLog.timingBreakdown.translation_queue_wait, color: "bg-slate-400" },
                { label: "Translation", val: hoveredLog.timingBreakdown.translation, color: "bg-violet-500" },
                { label: "TTS Queue Wait", val: hoveredLog.timingBreakdown.tts_queue_wait, color: "bg-slate-400" },
                { label: "TTS (Text→Speech)", val: hoveredLog.timingBreakdown.tts, color: "bg-rose-500" },
              ].map((item, i) => {
                const pct = hoveredLog.timingBreakdown!.total > 0
                  ? (item.val / hoveredLog.timingBreakdown!.total) * 100
                  : 0;
                return (
                  <div key={i} className="flex items-center gap-2">
                    <div className={`w-2 h-2 rounded-sm shrink-0 ${item.color}`} />
                    <span className="text-[10px] text-gray-600 flex-1 truncate">{item.label}</span>
                    <span className="text-[10px] font-mono tabular-nums text-gray-400 w-8 text-right">
                      {pct.toFixed(0)}%
                    </span>
                    <span className="text-[10px] font-mono tabular-nums text-gray-800 font-medium w-12 text-right">
                      {item.val.toFixed(2)}s
                    </span>
                  </div>
                );
              })}
            </div>
            <div className="mt-2.5 pt-2 border-t border-gray-100 flex items-center justify-between">
              <span className="text-[10px] font-semibold text-gray-500">Total End-to-End</span>
              <span className="text-[11px] font-mono font-bold text-gray-900">
                {hoveredLog.timingBreakdown.total.toFixed(2)}s
              </span>
            </div>
            <div className="mt-1.5 flex items-center gap-3 text-[9px] text-gray-400">
              <span>
                Queue: {(
                  hoveredLog.timingBreakdown.asr_queue_wait +
                  hoveredLog.timingBreakdown.translation_queue_wait +
                  hoveredLog.timingBreakdown.tts_queue_wait
                ).toFixed(2)}s
              </span>
              <span>
                Processing: {(
                  hoveredLog.timingBreakdown.preprocessing +
                  hoveredLog.timingBreakdown.asr +
                  hoveredLog.timingBreakdown.translation +
                  hoveredLog.timingBreakdown.tts
                ).toFixed(2)}s
              </span>
            </div>
          </div>,
          document.body
        );
      })()}
    </div>
  );
};

export default Dashboard;
