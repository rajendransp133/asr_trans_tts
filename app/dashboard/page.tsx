"use client";

import React, { useEffect, useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { signOut } from "next-auth/react";
import {
  FaMicrophone,
  FaMicrophoneSlash,
  FaFileUpload,
  FaPlayCircle,
} from "react-icons/fa";
import { ToastContainer, toast } from "react-toastify";
import "react-toastify/dist/ReactToastify.css";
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
    <div className="min-h-screen bg-slate-50">
      <ToastContainer />

      {/* Header */}
      <header className="w-full h-[60px] border-b-2 border-gray-300 shadow-lg flex justify-between items-center px-6 bg-white">
        <span className="text-lg font-bold text-gray-800">
          Live Speech to Speech Translation Dashboard
        </span>
        <div className="flex items-center gap-3">
          {started && (
            <span className="flex items-center gap-1.5 text-green-600 text-sm font-medium">
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-green-500" />
              </span>
              Live
            </span>
          )}
          <button
            onClick={handleLogout}
            className="p-2 rounded-full bg-slate-500 hover:bg-slate-600 text-white transition"
            title="Logout"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth="1.5"
              stroke="currentColor"
              className="h-5 w-5"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M15.75 9V5.25A2.25 2.25 0 0 0 13.5 3h-6a2.25 2.25 0 0 0-2.25 2.25v13.5A2.25 2.25 0 0 0 7.5 21h6a2.25 2.25 0 0 0 2.25-2.25V15m3 0 3-3m0 0-3-3m3 3H9"
              />
            </svg>
          </button>
        </div>
      </header>

      {/* Configure Translation Card */}
      <div className="px-6 pt-6">
        <div className="bg-white rounded-xl shadow-md border border-gray-200 p-6">
          <h2 className="text-base font-bold text-gray-800 mb-5">
            Configure Translation
          </h2>

          <div className="flex flex-col lg:flex-row gap-6 lg:gap-10">
            {/* Source Language */}
            <div className="flex-1">
              <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">
                Source Language
              </label>
              <div className="flex gap-3">
                <button
                  onClick={() => {
                    if (!started) {
                      setInputLang("hi");
                      inputLangRef.current = "hi";
                    }
                  }}
                  disabled={started}
                  className={`flex-1 py-2.5 px-4 rounded-full border-2 text-sm font-medium transition-all duration-150 ${
                    inputLang === "hi"
                      ? "border-indigo-500 bg-indigo-50 text-indigo-700"
                      : "border-gray-200 bg-white text-gray-600 hover:border-gray-300"
                  } disabled:opacity-60 disabled:cursor-not-allowed`}
                >
                  Hindi → Tamil
                </button>
                <button
                  onClick={() => {
                    if (!started) {
                      setInputLang("en");
                      inputLangRef.current = "en";
                    }
                  }}
                  disabled={started}
                  className={`flex-1 py-2.5 px-4 rounded-full border-2 text-sm font-medium transition-all duration-150 ${
                    inputLang === "en"
                      ? "border-indigo-500 bg-indigo-50 text-indigo-700"
                      : "border-gray-200 bg-white text-gray-600 hover:border-gray-300"
                  } disabled:opacity-60 disabled:cursor-not-allowed`}
                >
                  English → Tamil
                </button>
              </div>
            </div>

            {/* Input Method */}
            <div className="flex-1">
              <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">
                Input Method
              </label>
              <div className="flex gap-3">
                <button
                  onClick={() => {
                    if (!started) {
                      setInputMethod("mic");
                      setSelectedFile(null);
                    }
                  }}
                  disabled={started}
                  className={`flex-1 flex items-center justify-center gap-2 py-2.5 px-4 rounded-full border-2 text-sm font-medium transition-all duration-150 ${
                    inputMethod === "mic"
                      ? "border-indigo-500 bg-indigo-50 text-indigo-700"
                      : "border-gray-200 bg-white text-gray-600 hover:border-gray-300"
                  } disabled:opacity-60 disabled:cursor-not-allowed`}
                >
                  <FaMicrophone className="h-3.5 w-3.5" />
                  Microphone
                </button>
                <button
                  onClick={() => {
                    if (!started) setInputMethod("file");
                  }}
                  disabled={started}
                  className={`flex-1 flex items-center justify-center gap-2 py-2.5 px-4 rounded-full border-2 text-sm font-medium transition-all duration-150 ${
                    inputMethod === "file"
                      ? "border-indigo-500 bg-indigo-50 text-indigo-700"
                      : "border-gray-200 bg-white text-gray-600 hover:border-gray-300"
                  } disabled:opacity-60 disabled:cursor-not-allowed`}
                >
                  <FaFileUpload className="h-3.5 w-3.5" />
                  Upload File
                </button>
              </div>
            </div>
          </div>

          {/* File Upload Area */}
          {inputMethod === "file" && !started && (
            <div className="mt-5">
              <div
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-gray-300 rounded-xl py-6 text-center cursor-pointer hover:border-indigo-400 hover:bg-indigo-50/30 transition-colors"
              >
                {selectedFile ? (
                  <p className="text-sm text-gray-700 font-medium">
                    {selectedFile.name}
                  </p>
                ) : (
                  <p className="text-sm text-gray-400 italic">
                    Click to select an audio file
                  </p>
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

          {/* Action Buttons */}
          <div className="flex gap-4 mt-6">
            <button
              onClick={handleCancel}
              className="flex-1 py-2.5 rounded-full border-2 border-gray-200 text-sm font-medium text-gray-600 hover:bg-gray-50 transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={startStreaming}
              disabled={!canBeginStreaming}
              className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-full text-sm font-semibold transition-all duration-150 ${
                canBeginStreaming
                  ? "bg-indigo-500 hover:bg-indigo-600 text-white shadow-md"
                  : "bg-gray-200 text-gray-400 cursor-not-allowed"
              }`}
            >
              <FaPlayCircle className="h-4 w-4" />
              Begin Streaming
            </button>
          </div>
        </div>
      </div>

      {/* Log Tabs + Table */}
      <div className="px-6 pt-6 pb-24">
        {/* Tabs */}
        <div className="flex border-b border-gray-200">
          <button
            onClick={() => setActiveLogTab("hi")}
            className={`px-5 py-2.5 text-sm font-semibold border-b-2 transition-colors ${
              activeLogTab === "hi"
                ? "border-indigo-500 text-indigo-600"
                : "border-transparent text-gray-500 hover:text-gray-700"
            }`}
          >
            Hindi Logs
            <span
              className={`ml-2 text-xs font-bold px-1.5 py-0.5 rounded-full ${
                activeLogTab === "hi"
                  ? "bg-indigo-100 text-indigo-600"
                  : "bg-gray-100 text-gray-500"
              }`}
            >
              {hindiLogs.length}
            </span>
          </button>
          <button
            onClick={() => setActiveLogTab("en")}
            className={`px-5 py-2.5 text-sm font-semibold border-b-2 transition-colors ${
              activeLogTab === "en"
                ? "border-indigo-500 text-indigo-600"
                : "border-transparent text-gray-500 hover:text-gray-700"
            }`}
          >
            English Logs
            <span
              className={`ml-2 text-xs font-bold px-1.5 py-0.5 rounded-full ${
                activeLogTab === "en"
                  ? "bg-indigo-100 text-indigo-600"
                  : "bg-gray-100 text-gray-500"
              }`}
            >
              {englishLogs.length}
            </span>
          </button>
        </div>

        {/* Logs Table */}
        <div className="bg-white rounded-b-xl shadow-md border border-t-0 border-gray-200 overflow-hidden">
          <div className="overflow-auto max-h-[calc(100vh-420px)]">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-gray-50 z-10">
                <tr className="text-left text-gray-600 text-xs uppercase tracking-wider">
                  <th className="px-4 py-3 w-10">#</th>
                  <th className="px-4 py-3 w-24">Time</th>
                  <th className="px-4 py-3">
                    Transcription ({LANG_LABELS[activeLogTab] || activeLogTab})
                  </th>
                  <th className="px-4 py-3">Translation (Tamil)</th>
                  <th className="px-4 py-3 w-32 text-center">Audio Duration</th>
                  <th className="px-4 py-3 w-32 text-center">Response Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {activeLogs.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-4 py-16 text-center text-gray-400"
                    >
                      <div className="flex flex-col items-center gap-2">
                        <FaMicrophone className="h-8 w-8 text-gray-300" />
                        <p>
                          No {LANG_LABELS[activeLogTab]} logs yet. Start
                          streaming to see results.
                        </p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  activeLogs.map((log, index) => (
                    <tr
                      key={log.id}
                      className={`transition-colors ${
                        log.isPauseEvent
                          ? "bg-amber-50/80"
                          : "hover:bg-blue-50/50"
                      }`}
                    >
                      <td className="px-4 py-3 text-gray-400 font-mono text-xs">
                        {activeLogs.length - index}
                      </td>
                      <td className="px-4 py-3 text-gray-500 font-mono text-xs whitespace-nowrap">
                        {log.time}
                      </td>
                      <td className="px-4 py-3 font-medium">
                        {log.isPauseEvent ? (
                          <span className="inline-flex items-center gap-1.5 text-amber-700 italic text-xs">
                            {log.transcription.includes("Paused") ? (
                              <FaMicrophoneSlash className="h-3 w-3" />
                            ) : (
                              <FaMicrophone className="h-3 w-3" />
                            )}
                            {log.transcription}
                          </span>
                        ) : (
                          <span className="text-gray-800">
                            {log.transcription || (
                              <span className="text-gray-300 italic">—</span>
                            )}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-gray-800">
                        {log.isPauseEvent ? (
                          <span className="text-gray-300 italic">—</span>
                        ) : (
                          log.translation || (
                            <span className="text-gray-300 italic">—</span>
                          )
                        )}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span className="inline-block bg-blue-100 text-blue-700 text-xs font-semibold px-2 py-0.5 rounded-full">
                          {log.chunkDuration}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span
                          className={`inline-block text-xs font-semibold px-2 py-0.5 rounded-full ${
                            parseFloat(log.processingTime) > 10
                              ? "bg-red-100 text-red-700"
                              : parseFloat(log.processingTime) > 5
                              ? "bg-yellow-100 text-yellow-700"
                              : "bg-green-100 text-green-700"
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
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50">
          <button
            onClick={toggleMicPause}
            className={`flex items-center gap-2 px-6 py-3 rounded-full shadow-lg text-white text-sm font-semibold transition-all duration-200 ${
              micPaused
                ? "bg-green-600 hover:bg-green-700"
                : "bg-amber-500 hover:bg-amber-600"
            }`}
            title={micPaused ? "Resume Microphone" : "Pause Microphone"}
          >
            {micPaused ? (
              <>
                <FaMicrophone className="h-5 w-5" />
                <span>Resume Mic</span>
              </>
            ) : (
              <>
                <FaMicrophoneSlash className="h-5 w-5" />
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
