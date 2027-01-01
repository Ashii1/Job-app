import { GoogleGenAI } from '@google/genai';
import fs from 'node:fs';
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
const FACTS = 'data/facts.json';
export const facts = (): Record<string, string> =>
  fs.existsSync(FACTS) ? JSON.parse(fs.readFileSync(FACTS, 'utf8')) : {};
export const remember = (q: string, a: string) =>
  fs.writeFileSync(FACTS, JSON.stringify({ ...facts(), [q]: a }, null, 2));
export async function think<T>(system: string, input: object): Promise<T> {
  const resume = fs.readFileSync('data/resume.pdf').toString('base64');
  const res = await ai.models.generateContent({
    model: process.env.GEMINI_MODEL!,
    contents: [{ role: 'user', parts: [
      { inlineData: { mimeType: 'application/pdf', data: resume } },
      { text: JSON.stringify({ confirmedByCandidate: facts(), ...input }) },
    ] }],
    config: { systemInstruction: system, responseMimeType: 'application/json' },
  });
  return JSON.parse(res.text!) as T;
}
