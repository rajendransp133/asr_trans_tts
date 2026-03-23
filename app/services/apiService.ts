import axios from "axios";
import API_ENDPOINTS from "../config/api";

class ApiService {
  // Text-to-Speech
  static async textToSpeech(text: string, target: string) {
    try {
      const payload = { text, target };
      console.log("[TTS API Request]", { url: API_ENDPOINTS.TTS, payload });
      const response = await axios.post(API_ENDPOINTS.TTS, payload);
      return response.data;
    } catch (error) {
      console.error("TTS request failed:", error);
      throw error;
    }
  }

  // WebSocket Connection
  static createWebSocket(
    lang: "hi" | "en" | "hi-ml",
    onOpen: (event: Event) => void,
    onMessage: (event: MessageEvent) => void,
    onError: (event: Event) => void,
    onClose: (event: CloseEvent) => void
  ) {
    const uri =
      lang === "en"
        ? API_ENDPOINTS.WEBSOCKET_EN
        : lang === "hi-ml"
        ? API_ENDPOINTS.WEBSOCKET_HI_ML
        : API_ENDPOINTS.WEBSOCKET;
    const ws = new WebSocket(uri);

    ws.onopen = onOpen;
    ws.onmessage = onMessage;
    ws.onerror = onError;
    ws.onclose = onClose;

    return ws;
  }
}

export default ApiService;
