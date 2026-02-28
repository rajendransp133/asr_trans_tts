const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL || "";
const WS_BASE_URL = process.env.NEXT_PUBLIC_WS_BASE_URL || "";

export const API_ENDPOINTS = {
  // WebSocket
  WEBSOCKET: WS_BASE_URL,
  WEBSOCKET_EN: `${WS_BASE_URL}/ws/en`,

  // Translation
  TRANSLATE: `${API_BASE_URL}/translate`,

  // Text-to-Speech
  TTS: `${API_BASE_URL}/tts`,
};

export default API_ENDPOINTS;
