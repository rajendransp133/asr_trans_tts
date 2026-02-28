import axios from "axios";
import API_ENDPOINTS from "../config/api";

class ApiService {
  // Translation
  static async translate(text: string, source: string, target: string) {
    try {
      const response = await axios.post(API_ENDPOINTS.TRANSLATE, {
        text,
        source,
        target,
      });
      return response.data;
    } catch (error) {
      console.error("Translation failed:", error);
      throw error;
    }
  }

  // Text-to-Speech
  static async textToSpeech(text: string, target: string) {
    try {
      const response = await axios.post(API_ENDPOINTS.TTS, {
        text,
        target,
      });
      return response.data;
    } catch (error) {
      console.error("TTS request failed:", error);
      throw error;
    }
  }

  // WebSocket Connection
  static createWebSocket(
    onOpen: (event: Event) => void,
    onMessage: (event: MessageEvent) => void,
    onError: (event: Event) => void,
    onClose: (event: CloseEvent) => void
  ) {
    const ws = new WebSocket(API_ENDPOINTS.WEBSOCKET);

    ws.onopen = onOpen;
    ws.onmessage = onMessage;
    ws.onerror = onError;
    ws.onclose = onClose;

    return ws;
  }
}

export default ApiService;
