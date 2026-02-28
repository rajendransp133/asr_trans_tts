const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL || "";
const WS_BASE_URL = process.env.NEXT_PUBLIC_WS_BASE_URL || "";

export const API_ENDPOINTS = {
  // WebSocket
  WEBSOCKET: WS_BASE_URL,

  // Authentication
  LOGIN: `${API_BASE_URL}/login`,
  REGISTER: `${API_BASE_URL}/register`,

  // IO Operations
  IO: `${API_BASE_URL}/io`,
  IO_BY_ADDRESS: (clientAddress: string) => `${API_BASE_URL}/io/${clientAddress}`,
  IO_UPDATE_SETTINGS: (clientAddress: string) =>
    `${API_BASE_URL}/io/update_settings/${clientAddress}`,
  IO_GET_SETTINGS: (clientAddress: string) =>
    `${API_BASE_URL}/io/get_settings/${clientAddress}`,
  IO_DEL_SETTINGS: (clientAddress: string) =>
    `${API_BASE_URL}/io/del_settings/${clientAddress}`,

  // Transliteration
  TRANSLITERATE: `${API_BASE_URL}/transliterate`,

  // Translation
  TRANSLATE: `${API_BASE_URL}/translate`,

  // Text-to-Speech
  TTS: `${API_BASE_URL}/tts`,

  // CSV Download
  DOWNLOAD_CSV: (clientAddress: string) =>
    `${API_BASE_URL}/download-csv/${clientAddress}`,
};

export default API_ENDPOINTS;
