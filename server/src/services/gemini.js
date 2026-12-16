
import { GoogleGenerativeAI } from '@google/generative-ai';

export function isGeminiConfigured() {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

export function geminiUnavailableMessage() {
  return 'Gemini API is not configured. Add GEMINI_API_KEY to the server .env file. All non-AI features remain available.';
}

function getModel() {
  if (!isGeminiConfigured()) return null;

  const client = new GoogleGenerativeAI(
    process.env.GEMINI_API_KEY.trim()
  );

  const modelName =
    process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash';

  return client.getGenerativeModel({
    model: modelName
  });
}

export async function generateText(prompt) {
  const model = getModel();

  if (!model) {
    const err = new Error(geminiUnavailableMessage());
    err.code = 'GEMINI_UNCONFIGURED';
    throw err;
  }

  try {
    console.log(
      'Using Gemini model:',
      process.env.GEMINI_MODEL || 'gemini-2.5-flash'
    );

    const result = await model.generateContent(prompt);
    const response = result.response.text();

    console.log('Gemini response generated successfully');

    return response;

  } catch (error) {
    const message = String(error?.message || 'Unknown error');
    const key = process.env.GEMINI_API_KEY?.trim();

    console.error('Gemini API Error:', {
      status: error?.status,
      message: key
        ? message.split(key).join('[REDACTED]')
        : message
    });

    if (error?.status === 429) {
      throw new Error('Gemini API quota exceeded.');
    }

    if (error?.status === 404) {
      throw new Error('Gemini model is unavailable.');
    }

    if (error?.status === 403) {
      throw new Error('Gemini API permission denied.');
    }

    throw new Error(
      'Gemini request failed. Check backend terminal for details.'
    );
  }
}

export async function generateJson(prompt) {
  const text = await generateText(
    `${prompt}\n\nReturn valid JSON only.`
  );

  const cleaned = text.replace(/```json|```/g, '').trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    return { summary: text };
  }
}
