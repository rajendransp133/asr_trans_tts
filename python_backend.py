from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
import asyncio
import json
import os
import requests
import numpy as np
import soundfile as sf
from scipy.signal import resample
import concurrent.futures
from datetime import datetime
import wave
import torch
import logging
import time
import uuid
from silero_vad import load_silero_vad, read_audio, get_speech_timestamps
logging.getLogger('mosestokenizer.sentsplitter.MosesSentenceSplitter').setLevel(logging.WARNING)

model = load_silero_vad()
logging.info("Silero VAD model loaded")

# External translation API for hi->ta and en->ta
TRANSLATION_API_URL = "http://164.52.222.33:8500/translate/batch"

# from faster_whisper import WhisperModel
# import NeMo.nemo.collections.asr as nemo_asr

app = FastAPI()

origins = [
    "*"
]

app.add_middleware(
    CORSMiddleware,
    allow_origins="*",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def log_requests(request: Request, call_next):
    logging.info(f"HTTP {request.method} {request.url.path}")
    response = await call_next(request)
    logging.info(f"HTTP {request.method} {request.url.path} status={response.status_code}")
    return response

class obj21(BaseModel):
    text: str
    target: str

class TranslationRequest(BaseModel):
    text: str
    target: str
    source: str = "hi"

SAVE_DIR = "audio_chunks_2"
os.makedirs(SAVE_DIR, exist_ok=True)

CHUNK_DURATION = 6  # in seconds
SAMPLE_RATE = 48000
TARGET_SAMPLE_RATE = 16000
CHUNK_SIZE = SAMPLE_RATE * 2 * CHUNK_DURATION  # 2 bytes per sample
VOLUME_SCALE = 3.0
THRESHOLD = 1000
LAST_SECOND_SIZE = SAMPLE_RATE 
NUM_WORKERS = 4

device = torch.device("cuda" if torch.cuda.is_available() else "cpu")

audio_queue = asyncio.Queue()
models_lock = asyncio.Lock()
models = {}

ASR_URL = "https://micah-breeziest-hardily.ngrok-free.dev/transcribe"
ENGLISH_ASR_URL = "https://bubbleless-nonfactually-maritza.ngrok-free.dev/predictions/whisper_asr"

PAYLOAD_TEMPLATE_PATH = os.path.join(os.path.dirname(__file__), "payload.json")
try:
    with open(PAYLOAD_TEMPLATE_PATH, "r", encoding="utf-8") as f:
        _payload_template = json.load(f)
        REF_AUDIO_BASE64 = _payload_template.get("ref_audio_base64", "")
except Exception as e:
    logging.warning(f"Failed to load payload template: {e}")
    REF_AUDIO_BASE64 = ""
else:
    logging.info(f"Loaded payload template from {PAYLOAD_TEMPLATE_PATH}")

def translate_via_api(text: str, source: str, target: str) -> str:
    """
    Translate text using external API (http://164.52.222.33:8500/translate/batch).
    Supports hi->ta and en->ta only.
    """
    logging.info(
        f"Translation Request | source={source} | target={target} | "
        f"input_len={len(text)} | input=\"{text[:100]}\""
    )
    if source == target:
        logging.info("Translation Skipped | source==target")
        return text
    if source not in ("hi", "en") or target != "ta":
        logging.warning(
            f"Translation Skipped | API supports hi->ta and en->ta only, got {source}->{target}"
        )
        return ""

    start_time = time.time()
    try:
        payload = {
            "texts": [text],
            "source_lang": source,
            "target_lang": target,
        }
        response = requests.post(
            TRANSLATION_API_URL,
            json=payload,
            timeout=30,
        )
        duration = time.time() - start_time

        if response.status_code == 200:
            data = response.json()
            # Handle common response formats: translations, results, or list directly
            if isinstance(data, list):
                translations = data
            else:
                translations = data.get("translations") or data.get("results") or data.get("translated_texts") or []
            result = translations[0] if translations else ""
            logging.info(
                f"Translation Success | {source}→{target} | duration={duration:.2f}s | "
                f"output_len={len(result)} | output=\"{result[:100]}\""
            )
            return result
        else:
            logging.warning(
                f"Translation Failed | {source}→{target} | status={response.status_code} | "
                f"duration={duration:.2f}s | response={response.text[:200]}"
            )
            return ""
    except Exception as e:
        duration = time.time() - start_time
        logging.error(
            f"Translation Failed | {source}→{target} | duration={duration:.2f}s | error={str(e)}",
            exc_info=True
        )
        return ""


def transcribe_model(filename, language):
    """Transcribe audio file using ASR API."""
    if language == "hi":
        try:
            correlation_id = str(uuid.uuid4())
            logging.info(
                f"ASR Request | correlation_id={correlation_id} | "
                f"file={os.path.basename(filename)} | lang={language}"
            )
            start_time = time.time()
            
            with open(filename, "rb") as f:
                files = {
                    "file": (os.path.basename(filename), f, "audio/wav")
                }
                headers_asr = {
                    "correlation-id": correlation_id
                }
                response = requests.post(ASR_URL, headers=headers_asr, files=files)
                duration = time.time() - start_time
                
                if response.status_code == 200:
                    response_data = response.json()
                    transcript = response_data.get('transcript', '')
                    logging.info(
                        f"ASR Success | correlation_id={correlation_id} | "
                        f"duration={duration:.2f}s | transcript_len={len(transcript)} | "
                        f"transcript=\"{transcript}\""
                    )
                    return transcript
                else:
                    logging.warning(
                        f"ASR Failed | correlation_id={correlation_id} | "
                        f"status={response.status_code} | response={response.text}"
                    )
                    return ""
                    
        except Exception as e:
            logging.error(f"ASR Error | file={filename} | error={str(e)}", exc_info=True)
            return ""
    elif language == "en":
        try:
            correlation_id = str(uuid.uuid4())
            logging.info(
                f"English ASR Request | correlation_id={correlation_id} | "
                f"file={os.path.basename(filename)} | lang={language}"
            )
            start_time = time.time()
            
            with open(filename, "rb") as f:
                response = requests.post(ENGLISH_ASR_URL, data=f)
                duration = time.time() - start_time
                
                if response.status_code == 200:
                    transcript = response.content.decode('utf-8').strip()
                    try:
                        data = json.loads(transcript)
                        if isinstance(data, dict):
                            transcript = data.get('text', data.get('transcript', str(data)))
                    except (json.JSONDecodeError, ValueError):
                        pass
                    logging.info(
                        f"English ASR Success | correlation_id={correlation_id} | "
                        f"duration={duration:.2f}s | transcript=\"{transcript}\""
                    )
                    return transcript
                else:
                    logging.warning(
                        f"English ASR Failed | correlation_id={correlation_id} | "
                        f"status={response.status_code} | response={response.text}"
                    )
                    return ""
                    
        except Exception as e:
            logging.error(f"English ASR Error | file={filename} | error={str(e)}", exc_info=True)
            return ""
    else:
        logging.warning(f"ASR Skipped | unsupported language={language}")
        return ""

async def process_audio():
    logging.info("process_audio: worker started")
    while True:
        chunk_data, client_address, di, websocket, timestamp, client_sample_rate = await audio_queue.get()
        logging.info(f"process_audio: chunk received client={client_address} samples={len(chunk_data)} sampleRate={client_sample_rate}")

        pipeline_start_time = time.time()
        
        # Check if WebSocket is still connected before processing
        try:
            # Verify connection is still alive by checking client state
            if websocket.client_state.name != "CONNECTED":
                logging.warning(
                    f"Skipping processing for {client_address}: "
                    f"WebSocket state is {websocket.client_state.name}"
                )
                audio_queue.task_done()
                continue
        except Exception as state_check_error:
            logging.warning(f"Could not verify WebSocket state: {state_check_error}")
        
        try:
            required_transcriptions = list(di["transcription"].keys())
            logging.info(f"process_audio: required_transcriptions={required_transcriptions}")

            # Resample chunk data to TARGET_SAMPLE_RATE (16000 Hz) before saving
            num_samples = int(len(chunk_data) * TARGET_SAMPLE_RATE / client_sample_rate)
            resampled_chunk = resample(chunk_data, num_samples).astype(np.int16)
            
            chunk_filename = os.path.join(SAVE_DIR, f"{client_address}_{datetime.now().strftime('%Y%m%d%H%M%S')}.wav")
            sf.write(chunk_filename, resampled_chunk, TARGET_SAMPLE_RATE, format="WAV")
            
            # Apply volume scaling to the resampled data
            resampled_chunk = (resampled_chunk * VOLUME_SCALE).clip(min=-32768, max=32767).astype(np.int16)
            
            THRESHOLD_DB = -55 

            # Analyze last second for silence - no need to resample again
            last_second = resampled_chunk[-TARGET_SAMPLE_RATE:] if len(resampled_chunk) >= TARGET_SAMPLE_RATE else resampled_chunk
            squared = np.mean(last_second.astype(np.float32) ** 2)
            rms = np.sqrt(squared) if squared > 0 else 0
            dB = 20 * np.log10(rms / 32768) if rms > 0 else -np.inf
            
            if dB < THRESHOLD_DB:
                logging.info(f"Audio below threshold ({dB:.1f} dBFS), skipping chunk.")
                os.remove(chunk_filename)
                continue

            
            # No need to resample again, just use the already resampled file
            wav = read_audio(chunk_filename)
            speech_timestamps = get_speech_timestamps(
            wav,
            model,
            return_seconds=True,
            )
            logging.info(f"Speech timestamps: {speech_timestamps}")
            
            if len(speech_timestamps) == 0:
                logging.info("No speech detected in chunk, skipping.")
                os.remove(chunk_filename)
                continue

            # Perform transcriptions
            transcriptions = {}
            with concurrent.futures.ThreadPoolExecutor() as executor:
                futures = {
                    lang: executor.submit(transcribe_model, chunk_filename, lang)
                    for lang in required_transcriptions
                }
                transcriptions = {lang: future.result() for lang, future in futures.items()}

            logging.info(f"process_audio: transcriptions={transcriptions}")
            di["transcription"] = transcriptions

            # ========== FULL PIPELINE: ASR → Translation → TTS ==========
            
            source_lang = None
            source_text = ""
            for lang in required_transcriptions:
                if transcriptions.get(lang) and transcriptions[lang].strip():
                    source_lang = lang
                    source_text = transcriptions[lang]
                    break
            
            tamil_translation = ""
            tts_audio_base64 = ""
            
            # Step 1: Translate source language to Tamil using external API
            if source_lang and source_text:
                try:
                    loop = asyncio.get_event_loop()
                    tamil_translation = await loop.run_in_executor(
                        None,
                        lambda t=source_text, s=source_lang: translate_via_api(t, source=s, target='ta'),
                    )
                    
                    if 'translation' not in di:
                        di['translation'] = {}
                    if source_lang not in di['translation']:
                        di['translation'][source_lang] = {}
                    di['translation'][source_lang]['ta'] = tamil_translation
                    
                    logging.info(f"Translation: [{source_lang}] {source_text} → [ta] {tamil_translation}")
                    
                except Exception as e:
                    logging.error(f"Pipeline Translation Error | {source_lang}→ta | error={str(e)}", exc_info=True)
                    di['translation'] = {source_lang: {'ta': ''}}
            else:
                default_lang = list(required_transcriptions)[0] if required_transcriptions else "hi"
                logging.info(f"process_audio: no transcript for {default_lang}, skipping translation")
                di['translation'] = {default_lang: {'ta': ''}}
            
            # Step 2: Generate TTS for Tamil translation
            if tamil_translation:
                try:
                    TTS_URL = "https://bubble-sas-tobago-salt.trycloudflare.com/v1/tts"
                    
                    params = {"lang": "hi"}
                    payload = {
                        "ref_text": "",
                        "gen_text": tamil_translation,
                        "ref_audio_base64": REF_AUDIO_BASE64,
                    }
                    
                    logging.info(
                        f"TTS Request | lang=hi | text_len={len(tamil_translation)} | "
                        f"text=\"{tamil_translation[:100]}\""
                    )
                    tts_start_time = time.time()
                    
                    loop = asyncio.get_event_loop()
                    tts_response = await loop.run_in_executor(
                        None,
                        lambda: requests.post(TTS_URL, params=params, json=payload, timeout=30)
                    )
                    tts_duration = time.time() - tts_start_time
                    
                    if tts_response.status_code == 200:
                        tts_audio_base64 = tts_response.json().get("audio_base64", "")
                        di['tts_audio'] = tts_audio_base64
                        logging.info(
                            f"TTS Success | duration={tts_duration:.2f}s | "
                            f"audio_base64_len={len(tts_audio_base64)}"
                        )
                    else:
                        logging.warning(
                            f"TTS Failed | status={tts_response.status_code} | "
                            f"duration={tts_duration:.2f}s | response={tts_response.text[:200]}"
                        )
                        di['tts_audio'] = ""
                        
                except Exception as e:
                    logging.error(f"TTS Error | error={str(e)}", exc_info=True)
                    di['tts_audio'] = ""
            else:
                logging.info("TTS Skipped | no Tamil translation available")
                di['tts_audio'] = ""
            
            # ==========================================

            # Calculate metrics
            chunk_duration_sec = len(chunk_data) / client_sample_rate
            processing_time = time.time() - pipeline_start_time

            _src = source_lang or (list(required_transcriptions)[0] if required_transcriptions else "hi")
            response_data = {
                "client_address": client_address,
                "data": {
                    "transcription": transcriptions,
                    "translation": di.get('translation', {}),
                    "tts_audio": di.get('tts_audio', ''),
                    "source_lang": _src,
                    "date": str(datetime.now().strftime("%Y-%m-%d")),
                    "time": str(datetime.now().strftime("%H:%M:%S")),
                    "chunk_duration": round(chunk_duration_sec, 2),
                    "processing_time": round(processing_time, 2),
                },
            }
            
            logging.info(
                f"Pipeline Complete | client={client_address} | source={_src} | "
                f"chunk_duration={chunk_duration_sec:.2f}s | processing_time={processing_time:.2f}s | "
                f"transcription=\"{transcriptions.get(_src, '')[:100]}\" | "
                f"translation_ta=\"{di.get('translation', {}).get(_src, {}).get('ta', '')[:100]}\" | "
                f"tts_audio_len={len(di.get('tts_audio', ''))}"
            )
            
            # Check if WebSocket is still connected before sending
            try:
                await websocket.send_text(json.dumps(response_data, ensure_ascii=False))
            except (WebSocketDisconnect, RuntimeError, Exception) as send_error:
                logging.warning(
                    f"Failed to send response to {client_address}: {send_error}. "
                    f"Client may have disconnected during processing."
                )
                # Don't re-raise, just log and continue cleanup

            os.remove(chunk_filename)

        except Exception as e:
            logging.error(f"process_audio: Error processing audio: {e}", exc_info=True)
            
            # Try to send error notification if connection still alive
            try:
                error_response = {
                    "status": "error",
                    "message": "Processing failed",
                    "data": {
                        "transcription": {},
                        "translation": {},
                        "tts_audio": "",
                        "date": str(datetime.now().strftime("%Y-%m-%d")),
                        "time": str(datetime.now().strftime("%H:%M:%S")),
                    }
                }
                await websocket.send_text(json.dumps(error_response, ensure_ascii=False))
            except:
                pass  # Client already disconnected, ignore
        finally:
            if os.path.exists(chunk_filename):
                try:
                    os.remove(chunk_filename)
                except:
                    pass
            audio_queue.task_done()
            
@app.on_event("startup")
async def startup_event():
    logging.basicConfig(
        level=logging.INFO,
        format='%(asctime)s - %(levelname)s - %(message)s',
        handlers=[logging.FileHandler('transcription.log'), logging.StreamHandler()]
    )
    for i in range(NUM_WORKERS):
        asyncio.create_task(process_audio())
    logging.info(f"startup: {NUM_WORKERS} audio processing workers started, application ready")

async def _handle_websocket(websocket: WebSocket, source_lang: str = "hi"):
    """Shared WebSocket handler for any source language → Tamil pipeline."""
    await websocket.accept()
    logging.info(f"websocket [{source_lang}]: client connected {websocket.client}")
    chunk_data = bytearray()
    last_second_audio = None
    client_address = f"{websocket.client.host}_{websocket.client.port}"
    timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    wave_data = bytearray()

    # Receive config message with client's actual sample rate
    client_sample_rate = SAMPLE_RATE
    try:
        config_raw = await asyncio.wait_for(websocket.receive_text(), timeout=10)
        config = json.loads(config_raw)
        client_sample_rate = int(config.get("sampleRate", SAMPLE_RATE))
        logging.info(f"Client {client_address} config: sampleRate={client_sample_rate}")
    except (asyncio.TimeoutError, Exception) as e:
        logging.warning(f"No config from {client_address}, using default sampleRate={SAMPLE_RATE}: {e}")

    # Dynamic chunk parameters based on client's actual sample rate
    chunk_size = client_sample_rate * 2 * CHUNK_DURATION
    silence_window = client_sample_rate * 3
    last_second_size = client_sample_rate
    min_chunk_samples = (chunk_size // CHUNK_DURATION) // 2

    ping_task = None
    last_activity_time = time.time()

    async def ping_client():
        try:
            while True:
                await asyncio.sleep(15)
                try:
                    await websocket.send_json({"ping": True, "timestamp": time.time()})
                except Exception as ping_error:
                    logging.warning(f"Failed to send ping to {client_address}: {ping_error}")
                    break
        except Exception as e:
            logging.error(f"Ping error for {client_address}: {str(e)}")

    try:
        ping_task = asyncio.create_task(ping_client())

        logging.info(
            f"WebSocket ready: client={client_address} sampleRate={client_sample_rate} "
            f"chunkSize={chunk_size}B chunkDuration={CHUNK_DURATION}s"
        )

        while True:
            try:
                data = await asyncio.wait_for(websocket.receive_bytes(), timeout=120)
                last_activity_time = time.time()
            except asyncio.TimeoutError:
                inactivity_duration = time.time() - last_activity_time
                logging.info(
                    f"Connection to {client_address} closing due to inactivity "
                    f"({inactivity_duration:.1f}s, threshold: 120s)"
                )
                break

            wave_data.extend(data)
            chunk_data.extend(data)

            if len(chunk_data) >= silence_window:
                silence_chunk = np.frombuffer(chunk_data[-silence_window:], dtype=np.int16)

                if silence_chunk.size > 0 and np.max(np.abs(silence_chunk)) < THRESHOLD:
                    current_chunk = np.frombuffer(chunk_data[:-silence_window], dtype=np.int16)
                    if last_second_audio is not None:
                        current_chunk = np.concatenate([last_second_audio, current_chunk])
                    last_second_audio = current_chunk[-last_second_size // 2:]
                    if len(current_chunk) > min_chunk_samples:
                        chunk_di = {
                            "transcription": {source_lang: ""},
                            "translation": {source_lang: {"ta": ""}},
                            "tts_audio": ""
                        }
                        logging.info(f"websocket: queuing chunk (silence) {len(current_chunk)} samples")
                        await audio_queue.put((current_chunk, client_address, chunk_di, websocket, timestamp, client_sample_rate))
                    else:
                        logging.info(f"Audio below threshold, skipping chunk.")
                    chunk_data = chunk_data[-silence_window:]
                    continue

            if len(chunk_data) >= chunk_size:
                current_chunk = np.frombuffer(chunk_data[:chunk_size], dtype=np.int16)
                if last_second_audio is not None:
                    current_chunk = np.concatenate([last_second_audio, current_chunk])
                last_second_audio = current_chunk[-last_second_size // 2:]
                chunk_di = {
                    "transcription": {source_lang: ""},
                    "translation": {source_lang: {"ta": ""}},
                    "tts_audio": ""
                }
                logging.info(f"websocket: queuing chunk {len(current_chunk)} samples")
                await audio_queue.put((current_chunk, client_address, chunk_di, websocket, timestamp, client_sample_rate))
                chunk_data = chunk_data[chunk_size:]
                continue

    except WebSocketDisconnect:
        logging.info(f"Client {client_address} disconnected")
    except Exception as e:
        logging.error(f"WebSocket error for {client_address}: {str(e)}")
    finally:
        # Save accumulated audio once on disconnect (not per-message)
        if wave_data:
            try:
                os.makedirs("evaluate", exist_ok=True)
                eval_path = f"evaluate/{client_address}_{timestamp}_audio_stream.wav"
                wave_file = wave.open(eval_path, "wb")
                wave_file.setnchannels(1)
                wave_file.setsampwidth(2)
                wave_file.setframerate(client_sample_rate)
                wave_file.writeframes(wave_data)
                wave_file.close()
                logging.info(f"Saved evaluation audio for {client_address} ({len(wave_data)} bytes)")
            except Exception as e:
                logging.warning(f"Failed to save evaluation audio: {e}")

        if ping_task:
            ping_task.cancel()
            try:
                await ping_task
            except asyncio.CancelledError:
                pass

        logging.info(f"Client {client_address} connection closed, resources cleaned up")


@app.websocket("/")
async def websocket_endpoint_hi(websocket: WebSocket):
    """Hindi → Tamil pipeline (default)."""
    await _handle_websocket(websocket, source_lang="hi")


@app.websocket("/ws/en")
async def websocket_endpoint_en(websocket: WebSocket):
    """English → Tamil pipeline."""
    await _handle_websocket(websocket, source_lang="en")


@app.post("/translate")
async def translate_text(item: TranslationRequest):
    """
    Translate text using external API. Supports hi->ta and en->ta.
    Request: {"text": "नमस्ते", "target": "ta", "source": "hi"}
    Response: {"translation": "வணக்கம்", "success": true}
    """
    logging.info(
        f"POST /translate | source={item.source} | target={item.target} | "
        f"text_len={len(item.text)} | text=\"{item.text[:100]}\""
    )
    try:
        trans_start = time.time()
        loop = asyncio.get_event_loop()
        translation = await loop.run_in_executor(
            None,
            lambda: translate_via_api(
                item.text, source=item.source, target=item.target
            ),
        )
        trans_duration = time.time() - trans_start
        logging.info(
            f"POST /translate Success | {item.source}→{item.target} | "
            f"duration={trans_duration:.2f}s | output_len={len(translation)} | "
            f"output=\"{translation[:100]}\""
        )
        return {
            "translation": translation,
            "source": item.source,
            "target": item.target,
            "success": True,
        }
    except Exception as e:
        logging.error(f"POST /translate Error | {item.source}→{item.target} | error={str(e)}", exc_info=True)
        return {
            "translation": "",
            "error": str(e),
            "success": False,
        }

@app.post("/tts")
async def text_to_speech(item: obj21):
    """
    Text-to-Speech endpoint
    IMPORTANT: Always use target="hi" regardless of text language
    """
    logging.info(
        f"POST /tts | target={item.target} | text_len={len(item.text)} | "
        f"text=\"{item.text[:100]}\""
    )
    try:
        TTS_URL = "https://bubble-sas-tobago-salt.trycloudflare.com/v1/tts?lang=hi"
        
        
        payload = {
            "ref_text": "",
            "gen_text": item.text,
            "ref_audio_base64": REF_AUDIO_BASE64,
        }
        
        tts_start = time.time()
        response = requests.post(TTS_URL, json=payload)
        tts_duration = time.time() - tts_start
        
        if response.status_code == 200:
            audio_base64 = response.json()["audio_base64"]
            logging.info(
                f"POST /tts Success | duration={tts_duration:.2f}s | "
                f"audio_base64_len={len(audio_base64)}"
            )
            return {
                "success": True,
                "audio_base64": audio_base64
            }
        else:
            logging.warning(    
                f"POST /tts Failed | status={response.status_code} | "
                f"duration={tts_duration:.2f}s | response={response.text[:200]}"
            )
            return {
                "success": False,
                "error": f"TTS request failed with status {response.status_code}: {response.text}"
            }
            
    except Exception as e:
        logging.error(f"POST /tts Error | error={str(e)}", exc_info=True)
        return {
            "success": False,
            "error": f"Error in TTS: {str(e)}"
        }
