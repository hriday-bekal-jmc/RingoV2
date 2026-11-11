// Gemini document reader (AI読み取り).
// Sends a receipt / bill — image (incl. iPhone HEIC) or PDF — to Gemini and extracts
// date + total amount, plus optional custom fields.
//
// Required env:
//   GEMINI_API_KEY — Google AI Studio or Vertex API key
//   GEMINI_MODEL   — defaults to 'gemini-2.0-flash'; set a current Flash model in prod
//
// The extracted fields map to standard form field names via the ai_file_reader
// field config (target_date_field, target_amount_field). The caller is responsible
// for routing the result to the right form fields, and for only passing types
// fileSafety.isAiReadable accepts.

import { GoogleGenerativeAI, Part } from '@google/generative-ai';
import { env } from '../config/env';

export interface OcrResult {
  date:    string | null;  // ISO 8601 "YYYY-MM-DD" or null if not found
  amount:  number | null;  // integer yen amount, or null if not found
  raw:     string;         // raw Gemini response for debugging
  custom?: Record<string, string | null>; // semantic custom field extraction results
}

export interface CustomFieldSpec {
  name: string;  // target form field name
  hint: string;  // plain-language description for AI (e.g. "store or vendor name")
}

let _client: GoogleGenerativeAI | null = null;

function getClient(): GoogleGenerativeAI {
  if (_client) return _client;
  if (!env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY not set');
  _client = new GoogleGenerativeAI(env.GEMINI_API_KEY);
  return _client;
}

const TIMEOUT_MS = 30_000;
const PDF_NOTE = `If the document has several pages (e.g. a PDF), use the transaction date and the final grand total of the receipt/invoice, not subtotals or individual lines.`;

/**
 * One Gemini call returning parsed JSON. JSON mode (responseMimeType) instead of
 * stripping markdown fences; 30 s timeout; one retry on 429/503 (Gemini sheds load with
 * those, and a retry a second later usually succeeds). Anything else throws.
 */
async function generateJson(prompt: string, buffer: Buffer, mimeType: string): Promise<{ parsed: Record<string, unknown> | null; raw: string }> {
  const model = getClient().getGenerativeModel(
    { model: env.GEMINI_MODEL, generationConfig: { responseMimeType: 'application/json', temperature: 0 } },
    { timeout: TIMEOUT_MS },
  );
  const part: Part = { inlineData: { data: buffer.toString('base64'), mimeType } };

  let raw = '';
  for (let attempt = 0; ; attempt++) {
    try {
      raw = (await model.generateContent([prompt, part])).response.text().trim();
      break;
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (attempt === 0 && (status === 429 || status === 503)) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      throw err;
    }
  }
  try {
    const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim(); // older models ignore JSON mode
    const v = JSON.parse(cleaned) as unknown;
    return { parsed: v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null, raw };
  } catch {
    console.warn('[gemini] JSON parse failed. Raw response:', raw.slice(0, 500));
    return { parsed: null, raw };
  }
}

const SYSTEM_PROMPT = `
You are a receipt/bill OCR assistant.
Extract two pieces of information from the document:
1. The date on the receipt (the transaction/issue date, not a due date)
2. The total amount paid (the final grand total including tax)

Respond ONLY with valid JSON in this exact format:
{
  "date": "YYYY-MM-DD",
  "amount": 1234
}

Rules:
- "date" must be ISO 8601 format (YYYY-MM-DD). Use null if no date found.
- "amount" must be a plain integer (yen, no symbols, no decimals). Use null if not found.
- If the receipt shows amounts in other currencies, convert to the displayed number as-is (do not convert currencies).
- ${PDF_NOTE}
`.trim();

// Semantic extraction for custom (non-date, non-amount) fields.
// Best-effort: a failure yields nulls so the date/amount half still reaches the user.
export async function extractCustomFields(
  buffer: Buffer,
  mimeType: string,
  fields: CustomFieldSpec[],
): Promise<Record<string, string | null>> {
  const nulls = () => Object.fromEntries(fields.map((f) => [f.name, null]));
  if (fields.length === 0) return {};
  if (!env.GEMINI_API_KEY) return nulls();

  const fieldList = fields.map((f) => `- "${f.name}": ${f.hint}`).join('\n');
  const returnShape = `{\n${fields.map((f) => `  "${f.name}": "extracted text or null"`).join(',\n')}\n}`;

  const prompt = `You are reading a document (receipt, invoice, or business document — an image or a PDF).
Extract the following pieces of information. For each field, find text in the document that best matches the description.

Fields to extract:
${fieldList}

Return ONLY a JSON object in this exact format:
${returnShape}

Rules:
- Return null (not a string "null") for any field you cannot confidently find.
- Extract text exactly as it appears in the document.
- ${PDF_NOTE}`.trim();

  try {
    const { parsed } = await generateJson(prompt, buffer, mimeType);
    if (!parsed) return nulls();
    return Object.fromEntries(
      fields.map((f) => [f.name, typeof parsed[f.name] === 'string' ? (parsed[f.name] as string) : null]),
    );
  } catch (err) {
    console.warn('[gemini] custom extraction failed:', (err as Error).message);
    return nulls();
  }
}

export async function extractReceiptData(
  buffer: Buffer,
  mimeType: string,
): Promise<OcrResult> {
  if (!env.GEMINI_API_KEY) {
    throw new Error('Gemini not configured — set GEMINI_API_KEY');
  }

  const { parsed, raw } = await generateJson(SYSTEM_PROMPT, buffer, mimeType);
  if (!parsed) return { date: null, amount: null, raw };

  const date = typeof parsed.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.date)
    ? parsed.date
    : null;

  const amount = typeof parsed.amount === 'number' && Number.isFinite(parsed.amount)
    ? Math.round(parsed.amount)
    : typeof parsed.amount === 'string' && /^\d+$/.test(parsed.amount)
      ? parseInt(parsed.amount, 10)
      : null;

  return { date, amount, raw };
}
