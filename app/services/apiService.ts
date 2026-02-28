import axios from "axios";
import API_ENDPOINTS from "../config/api";

interface IOData {
  date: string;
  time: string;
  data: any;
  client_address: string;
}

interface Settings {
  [key: string]: any;
}

class ApiService {
  // Authentication
  static async login(username: string, password: string) {
    try {
      const response = await axios.post(API_ENDPOINTS.LOGIN, {
        username,
        password,
      });
      return response.data;
    } catch (error) {
      console.error("Login failed:", error);
      throw error;
    }
  }

  static async register(username: string, password: string, house: string) {
    try {
      const response = await axios.post(API_ENDPOINTS.REGISTER, {
        username,
        password,
        house,
      });
      return response.data;
    } catch (error) {
      console.error("Registration failed:", error);
      throw error;
    }
  }

  // IO Operations
  static async sendIOData(date: string, time: string, data: any, clientAddress: string) {
    try {
      const response = await axios.post(API_ENDPOINTS.IO, {
        date,
        time,
        data,
        client_address: clientAddress,
      });
      return response.data;
    } catch (error) {
      console.error("IO request failed:", error);
      throw error;
    }
  }

  static async getIOData(clientAddress: string) {
    try {
      const response = await axios.get(
        API_ENDPOINTS.IO_BY_ADDRESS(clientAddress)
      );
      return response.data;
    } catch (error) {
      console.error("Get IO data failed:", error);
      throw error;
    }
  }

  static async updateSettings(clientAddress: string, settings: Settings) {
    try {
      const response = await axios.post(
        API_ENDPOINTS.IO_UPDATE_SETTINGS(clientAddress),
        settings
      );
      return response.data;
    } catch (error) {
      console.error("Update settings failed:", error);
      throw error;
    }
  }

  static async getSettings(clientAddress: string) {
    try {
      const response = await axios.get(
        API_ENDPOINTS.IO_GET_SETTINGS(clientAddress)
      );
      return response.data;
    } catch (error) {
      console.error("Get settings failed:", error);
      throw error;
    }
  }

  static async deleteSettings(clientAddress: string) {
    try {
      const response = await axios.delete(
        API_ENDPOINTS.IO_DEL_SETTINGS(clientAddress)
      );
      return response.data;
    } catch (error) {
      console.error("Delete settings failed:", error);
      throw error;
    }
  }

  // Transliteration
  static async transliterate(text: string, target: string) {
    try {
      const response = await axios.post(API_ENDPOINTS.TRANSLITERATE, {
        text,
        target,
      });
      return response.data;
    } catch (error) {
      console.error("Transliteration failed:", error);
      throw error;
    }
  }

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

  // CSV Download
  static async downloadCSV(clientAddress: string) {
    try {
      const response = await fetch(API_ENDPOINTS.DOWNLOAD_CSV(clientAddress));
      if (!response.ok) {
        throw new Error("Failed to download CSV");
      }
      return await response.blob();
    } catch (error) {
      console.error("CSV download failed:", error);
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
