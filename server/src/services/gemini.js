import { GoogleGenerativeAI } from '@google/generative-ai';
import { AppError } from '../utils/AppError.js';

const DEFAULT_MODEL = 'gemini-2.5-flash';
const DEFAULT_TIMEOUT_MS = 20000;

let modelFactoryOverride = null;

/** Test hook: replace the Gemini model factory (pass null to restore the real client). */
export function setGeminiModelFactory(factory) {
  modelFactoryOverride = factory;
}

export function isGeminiConfigured() {
  return Boolean(modelFactoryOverride) || Boolean(process.env.GEMINI_API_KEY?.trim());
}

export function geminiUnavailableMessage() {
  return 'Gemini API is not configured. Add GEMINI_API_KEY to the server .env file. All non-AI features remain available.';
}

function geminiTimeoutMs() {
  const parsed = Number(process.env.GEMINI_TIMEOUT_MS);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : DEFAULT_TIMEOUT_MS;
}

function modelName() {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL;
}

function getModel() {
  if (modelFactoryOverride) return modelFactoryOverride();
  if (!isGeminiConfigured()) return null;
  const client = new GoogleGenerativeAI(process.env.GEMINI_API_KEY.trim());
  return client.getGenerativeModel({ model: modelName() }, { timeout: geminiTimeoutMs() });
}

function geminiError(message, code) {
  const error = new AppError(message, 503);
  error.code = code;
  return error;
}

/** Translate SDK/network failures into safe, user-facing 503 errors. Never exposes the API key. */
export function classifyGeminiError(error) {
  const status = Number(error?.status);
  const message = String(error?.message || '');
  if (error?.code === 'GEMINI_TIMEOUT' || error?.name === 'AbortError' || /aborted|timed? ?out/i.test(message)) {
    return geminiError('The AI service took too long to respond. Please try again.', 'GEMINI_TIMEOUT');
  }
  if (status === 429 || /quota|RESOURCE_EXHAUSTED/i.test(message)) {
    return geminiError('The AI service quota is exhausted. Please try again later.', 'GEMINI_QUOTA');
  }
  if (status === 401 || status === 403 || /API key not valid|API_KEY_INVALID|PERMISSION_DENIED/i.test(message)) {
    return geminiError('The AI service rejected the configured API key.', 'GEMINI_AUTH');
  }
  if (status === 404) {
    return geminiError('The configured Gemini model is unavailable.', 'GEMINI_MODEL');
  }
  return geminiError('The AI service is temporarily unavailable. Please try again.', 'GEMINI_UNAVAILABLE');
}

function redact(text) {
  const key = process.env.GEMINI_API_KEY?.trim();
  return key ? String(text).split(key).join('[REDACTED]') : String(text);
}

export async function generateText(prompt) {
  const model = getModel();
  if (!model) throw geminiError(geminiUnavailableMessage(), 'GEMINI_UNCONFIGURED');

  const timeoutMs = geminiTimeoutMs();
  let timer;
  try {
    // Belt and braces: the SDK timeout covers the HTTP request; this also bounds response parsing.
    const result = await Promise.race([
      model.generateContent(prompt),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const timeout = new Error('Gemini request timed out');
          timeout.code = 'GEMINI_TIMEOUT';
          reject(timeout);
        }, timeoutMs);
      }),
    ]);
    const text = result?.response?.text?.();
    if (typeof text !== 'string' || !text.trim()) {
      throw geminiError('The AI service returned an empty response. Please try again.', 'GEMINI_EMPTY');
    }
    return text;
  } catch (error) {
    if (error instanceof AppError) throw error;
    const classified = classifyGeminiError(error);
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'gemini_request_failed',
        model: modelName(),
        code: classified.code,
        status: error?.status ?? null,
        detail: redact(error?.message || '').slice(0, 300),
      })
    );
    throw classified;
  } finally {
    clearTimeout(timer);
  }
}

export async function generateJson(prompt) {
  const text = await generateText(`${prompt}\n\nReturn valid JSON only.`);
  const cleaned = text.replace(/```json|```/g, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    return { summary: text };
  }
}
