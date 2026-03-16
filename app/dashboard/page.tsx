"use client";

import React, { useEffect, useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { signOut } from "next-auth/react";
import { ToastContainer, toast } from "react-toastify";
import "react-toastify/dist/ReactToastify.css";
import {
  Mic,
  MicOff,
  Upload,
  Play,
  Download,
  LogOut,
  AudioLines,
} from "lucide-react";
import API_ENDPOINTS from "../config/api";

interface LogEntry {
  id: number;
  time: string;
  date: string;
  transcription: string;
  translation: string;
  chunkDuration: string;
  processingTime: string;
  isPauseEvent?: boolean;
  sourceLang: "hi" | "en";
}

const LANG_LABELS: Record<string, string> = {
  hi: "Hindi",
  en: "English",
};

const Dashboard = () => {
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [started, setStarted] = useState(false);
  const [inputMethod, setInputMethod] = useState<"mic" | "file">("mic");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [micPaused, setMicPaused] = useState(false);
  const micPausedRef = useRef(false);
  const [inputLang, setInputLang] = useState<"hi" | "en">("hi");
  const inputLangRef = useRef<"hi" | "en">("hi");
  const [activeLogTab, setActiveLogTab] = useState<"hi" | "en">("hi");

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
  const activeLogs = activeLogTab === "hi" ? hindiLogs : englishLogs;

  const getServerUri = () =>
    inputLangRef.current === "en"
      ? API_ENDPOINTS.WEBSOCKET_EN
      : API_ENDPOINTS.WEBSOCKET;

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
    audioQueueRef.current = [];
    isPlayingAudioRef.current = false;
    setStarted(false);
    setSelectedFile(null);
    micPausedRef.current = false;
    setMicPaused(false);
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
        wsRef.current.send(
          JSON.stringify({
            type: "config",
            sampleRate: audioContext.sampleRate,
          })
        );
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
        wsRef.current.send(
          JSON.stringify({
            type: "config",
            sampleRate: sampleRate,
          })
        );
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
    const uri = getServerUri();
    wsRef.current = new WebSocket(uri);

    wsRef.current.onopen = () => {
      console.log(`WebSocket connected (${inputLangRef.current}).`);
      if (inputMethod === "mic") {
        startAudioStream();
      } else if (inputMethod === "file") {
        startFileStream();
      }
    };

    wsRef.current.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);
        if (message.ping) return;

        const receivedData = message?.data;

        if (
          receivedData &&
          (receivedData.transcription || receivedData.translation)
        ) {
          const lang = receivedData.source_lang || inputLangRef.current;
          const sourceText = receivedData.transcription?.[lang] || "";
          const tamilText = receivedData.translation?.[lang]?.ta || "";

          const logEntry: LogEntry = {
            id: Date.now(),
            time: to12Hour(receivedData.time),
            date: receivedData.date || new Date().toLocaleDateString(),
            transcription: sourceText,
            translation: tamilText,
            chunkDuration: receivedData.chunk_duration
              ? `${receivedData.chunk_duration}s`
              : "—",
            processingTime: receivedData.processing_time
              ? `${receivedData.processing_time}s`
              : "—",
            sourceLang: lang as "hi" | "en",
          };

          setLogs((prev) => [logEntry, ...prev]);

          if (receivedData.tts_audio) {
            audioQueueRef.current.push(receivedData.tts_audio);
            playNextAudio();
          }
        }
      } catch (error) {
        console.error("Error parsing WebSocket data:", error);
      }
    };

    wsRef.current.onerror = (error) => {
      console.error("WebSocket error:", error);
      notify("WebSocket connection error.", "error");
    };

    wsRef.current.onclose = () => {
      console.log("WebSocket connection closed.");
      notify("Connection terminated.", "info");
    };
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
    setSelectedFile(null);
  };

  const toggleMicPause = () => {
    const newPaused = !micPausedRef.current;
    micPausedRef.current = newPaused;
    setMicPaused(newPaused);

    const logEntry: LogEntry = {
      id: Date.now(),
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

  const downloadCSV = (lang: "hi" | "en") => {
    const logsToExport = lang === "hi" ? hindiLogs : englishLogs;
    if (logsToExport.length === 0) {
      notify(`No ${LANG_LABELS[lang]} logs to export.`, "info");
      return;
    }

    const headers = [
      "#",
      "Time",
      "Date",
      "Transcription",
      "Translation (Tamil)",
      "Audio Duration",
      "Response Time",
    ];

    const rows = logsToExport.map((log, index) => [
      logsToExport.length - index,
      log.time,
      log.date,
      `"${(log.transcription || "").replace(/"/g, '""')}"`,
      `"${(log.translation || "").replace(/"/g, '""')}"`,
      log.chunkDuration,
      log.processingTime,
    ]);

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
    link.download = `${LANG_LABELS[lang]}_translation_logs_${new Date()
      .toISOString()
      .slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    notify(`${LANG_LABELS[lang]} logs exported.`, "success");
  };

  useEffect(() => {
    if (started) {
      connectWebSocket();
      return () => resetConnection();
    }
  }, [started]);

  const handleLogout = () => {
    localStorage.removeItem("sabhaType");
    signOut({ callbackUrl: "/login" });
  };

  const canBeginStreaming =
    !started && (inputMethod === "mic" || selectedFile !== null);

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
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
              {/* Source Language */}
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-2.5">
                  Source Language
                </label>
                <div className="flex w-full rounded-lg border border-gray-200 p-1 bg-gray-50">
                  <button
                    onClick={() => {
                      if (!started) {
                        setInputLang("hi");
                        inputLangRef.current = "hi";
                      }
                    }}
                    disabled={started}
                    className={`flex-1 px-2 sm:px-4 py-2 text-[11px] sm:text-xs font-medium rounded-md transition-all ${
                      inputLang === "hi"
                        ? "bg-white text-gray-900 shadow-sm"
                        : "text-gray-500 hover:text-gray-700"
                    } disabled:opacity-50 disabled:cursor-not-allowed`}
                  >
                    Hindi &rarr; Tamil
                  </button>
                  <button
                    onClick={() => {
                      if (!started) {
                        setInputLang("en");
                        inputLangRef.current = "en";
                      }
                    }}
                    disabled={started}
                    className={`flex-1 px-2 sm:px-4 py-2 text-[11px] sm:text-xs font-medium rounded-md transition-all ${
                      inputLang === "en"
                        ? "bg-white text-gray-900 shadow-sm"
                        : "text-gray-500 hover:text-gray-700"
                    } disabled:opacity-50 disabled:cursor-not-allowed`}
                  >
                    English &rarr; Tamil
                  </button>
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
                        ? "bg-white text-gray-900 shadow-sm"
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
                        ? "bg-white text-gray-900 shadow-sm"
                        : "text-gray-500 hover:text-gray-700"
                    } disabled:opacity-50 disabled:cursor-not-allowed`}
                  >
                    <Upload className="h-3 sm:h-3.5 w-3 sm:w-3.5" />
                    <span className="hidden sm:inline">Upload File</span>
                    <span className="sm:hidden">File</span>
                  </button>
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
                    ? "bg-gray-900 text-white hover:bg-gray-800"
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
            <button
              onClick={() => setActiveLogTab("hi")}
              className={`px-3 sm:px-4 py-1.5 text-xs font-medium rounded-md transition-all ${
                activeLogTab === "hi"
                  ? "bg-white text-gray-900 shadow-sm"
                  : "text-gray-500 hover:text-gray-700"
              }`}
            >
              Hindi
              <span className="ml-1.5 font-mono text-[10px] opacity-60 tabular-nums">
                {hindiLogs.length}
              </span>
            </button>
            <button
              onClick={() => setActiveLogTab("en")}
              className={`px-3 sm:px-4 py-1.5 text-xs font-medium rounded-md transition-all ${
                activeLogTab === "en"
                  ? "bg-white text-gray-900 shadow-sm"
                  : "text-gray-500 hover:text-gray-700"
              }`}
            >
              English
              <span className="ml-1.5 font-mono text-[10px] opacity-60 tabular-nums">
                {englishLogs.length}
              </span>
            </button>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <button
              onClick={() => downloadCSV("hi")}
              disabled={hindiLogs.length === 0}
              className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-medium text-gray-600 hover:text-gray-900 border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-gray-600"
              title="Download Hindi logs as CSV"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Hindi CSV</span>
              <span className="sm:hidden">Hindi</span>
            </button>
            <button
              onClick={() => downloadCSV("en")}
              disabled={englishLogs.length === 0}
              className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-medium text-gray-600 hover:text-gray-900 border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-gray-600"
              title="Download English logs as CSV"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">English CSV</span>
              <span className="sm:hidden">English</span>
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
                    <span className="hidden sm:inline">
                      Transcription ({LANG_LABELS[activeLogTab]})
                    </span>
                    <span className="sm:hidden">Trans.</span>
                  </th>
                  <th className="px-2 sm:px-3 py-2 sm:py-2.5 text-left font-medium text-gray-500 hidden md:table-cell">
                    Translation (Tamil)
                  </th>
                  <th className="px-2 sm:px-3 py-2 sm:py-2.5 text-right font-medium text-gray-500 w-16 sm:w-28 hidden lg:table-cell">
                    Duration
                  </th>
                  <th className="px-2 sm:px-3 py-2 sm:py-2.5 text-right font-medium text-gray-500 w-16 sm:w-28">
                    <span className="hidden sm:inline">Latency</span>
                    <span className="sm:hidden">Time</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {activeLogs.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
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
                            <span className="hidden sm:inline">
                              {log.transcription}
                            </span>
                            <span className="sm:hidden">
                              {log.transcription.includes("Paused")
                                ? "Paused"
                                : "Resumed"}
                            </span>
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
            className={`flex items-center gap-1.5 sm:gap-2 px-4 sm:px-5 py-2 sm:py-2.5 rounded-lg shadow-lg text-white text-[11px] sm:text-xs font-semibold transition-all ${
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
    </div>
  );
};

export default Dashboard;
